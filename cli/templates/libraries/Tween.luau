--!native
--!optimize 2
--!strict
--[=[
	Tween.luau — Native-C Buffer-Backed SoA Tween Scheduler
	- Single contiguous stride-32 `buffer` for all numeric/boolean per-tween state
	  (replaces 9 separate Luau heap arrays; 1x `buffer.copy` on swap-remove; 0 GC scanning):
	    +0  f64 : startTime
	    +8  f32 : delay
	    +12 f32 : duration
	    +16 u32 : id
	    +20 i16 : repeatCount (-1..32767)
	    +22 u16 : currentRepeat
	    +24 u32 : packed flags -> bits 0..1 (0x03) targetKind | bit 2 (0x04) reverses | bit 3 (0x08) isReversing
	- Zero-table `table.create` parallel object arrays for Instance/goal references.
	- Pooled runner coroutine for callbacks & markers.
]=]

local RunService = game:GetService("RunService")
local TweenService = game:GetService("TweenService")

export type Keyframe = { Time: number, Value: any }
export type Keyframes = { _isKeyframes: boolean, frames: { Keyframe } }

export type TweenHandle = {
	cancel: () -> (),
	onMarker: (time: number, callback: () -> ()) -> TweenHandle,
}

local Tween = {}

local STRIDE = 32
local INITIAL_CAP = 32

-- Buffer field byte offsets within each 32-byte stride
local OFF_START_TIME = 0   -- f64
local OFF_DELAY = 8        -- f32
local OFF_DURATION = 12    -- f32
local OFF_ID = 16          -- u32
local OFF_REPEAT = 20      -- i16
local OFF_CUR_REPEAT = 22  -- u16
local OFF_FLAGS = 24       -- u32
local OFF_MARKER_MASK = 28 -- u32 fired bitmask for up to 32 flat stride-2 markers

local KIND_MASK = 0x03
local FLAG_REVERSES = 0x04

-- Pre-classified per-property lerp dispatch tags (0 typeof() calls per frame in step())
local LERP_SNAP = 0
local LERP_NUM = 1
local LERP_METHOD = 2
local LERP_UDIM = 3
local LERP_KEYFRAMES = 4

local function classifyLerp(a: any, b: any): number
	if type(b) == "table" and b._isKeyframes then
		return LERP_KEYFRAMES
	end
	local ta = typeof(a)
	if ta == "number" and typeof(b) == "number" then
		return LERP_NUM
	end
	if ta == "UDim" and typeof(b) == "UDim" then
		return LERP_UDIM
	end
	if ta == "Vector3" or ta == "Vector2" or ta == "CFrame" or ta == "Color3" or ta == "UDim2" then
		return LERP_METHOD
	end
	return LERP_SNAP
end
local FLAG_IS_REVERSING = 0x08

local count = 0
local nextId = 1
local idToIndex: { [number]: number } = {}

local numCap = INITIAL_CAP
local numBuf: buffer = buffer.create(INITIAL_CAP * STRIDE)

-- Reference arrays (only GC-scanned fields)
local targets: { any } = table.create(INITIAL_CAP)
local easingStyles: { Enum.EasingStyle } = table.create(INITIAL_CAP)
local easingDirs: { Enum.EasingDirection } = table.create(INITIAL_CAP)
local goalsList: { { [string]: any } } = table.create(INITIAL_CAP)
local startValuesList: { { [string]: any } } = table.create(INITIAL_CAP)
local callbacks: { any } = table.create(INITIAL_CAP)
local markersList: { any } = table.create(INITIAL_CAP)
local markersFiredList: { any } = table.create(INITIAL_CAP)

local heartbeatConn: RBXScriptConnection? = nil

local freeThread: thread? = nil
local function callPooled(fn: () -> ())
	local acquired = freeThread
	freeThread = nil
	fn()
	freeThread = acquired
end
local function threadRunner()
	while true do
		callPooled(coroutine.yield())
	end
end
local function spawnPooled(fn: () -> ())
	if freeThread == nil then
		freeThread = coroutine.create(threadRunner)
		coroutine.resume(freeThread :: thread)
	end
	task.spawn(freeThread :: thread, fn)
end

local function growBufferIfNeeded(neededCount: number)
	if neededCount <= numCap then
		return
	end
	local newCap = numCap * 2
	local newBuf = buffer.create(newCap * STRIDE)
	buffer.copy(newBuf, 0, numBuf, 0, numCap * STRIDE)
	numBuf = newBuf
	numCap = newCap
end

local function lerp(a: any, b: any, t: number): any
	local ty = typeof(a)
	if ty ~= typeof(b) then
		return b
	end
	if ty == "number" then
		return a + (b - a) * t
	elseif ty == "UDim2" or ty == "Vector2" or ty == "Vector3" or ty == "Color3" or ty == "CFrame" then
		return a:Lerp(b, t)
	elseif ty == "UDim" then
		return UDim.new(a.Scale + (b.Scale - a.Scale) * t, a.Offset + (b.Offset - a.Offset) * t)
	end
	return b
end

local function sampleKeyframes(kf: Keyframes, t: number, startVal: any): any
	local frames = kf.frames
	local n = #frames
	if t <= 0 then
		return if frames[1].Time == 0 then frames[1].Value else startVal
	end
	if t >= 1 then
		return frames[n].Value
	end

	local p1Time = 0
	local p1Val = startVal
	local p2 = frames[1]
	for i = 1, n do
		local f = frames[i]
		if f.Time > t then
			p2 = f
			break
		end
		p1Time = f.Time
		p1Val = f.Value
	end
	return lerp(p1Val, p2.Value, (t - p1Time) / (p2.Time - p1Time))
end

-- O(1) swap-remove: 1x 32-byte buffer.copy + reference swap
local function removeAt(i: number)
	local dstOff = (i - 1) * STRIDE
	local removedId = buffer.readu32(numBuf, dstOff + OFF_ID)
	idToIndex[removedId] = nil

	local last = count
	if i ~= last then
		local srcOff = (last - 1) * STRIDE
		local movedId = buffer.readu32(numBuf, srcOff + OFF_ID)
		idToIndex[movedId] = i
		buffer.copy(numBuf, dstOff, numBuf, srcOff, STRIDE)

		targets[i] = targets[last]
		easingStyles[i] = easingStyles[last]
		easingDirs[i] = easingDirs[last]
		goalsList[i] = goalsList[last]
		startValuesList[i] = startValuesList[last]
		callbacks[i] = callbacks[last]
		markersList[i] = markersList[last]
		markersFiredList[i] = markersFiredList[last]
	end

	targets[last] = nil
	easingStyles[last] = nil :: any
	easingDirs[last] = nil :: any
	goalsList[last] = nil :: any
	startValuesList[last] = nil :: any
	callbacks[last] = nil
	markersList[last] = nil
	markersFiredList[last] = nil
	count = last - 1
end

local function step()
	local now = os.clock()
	local i = count
	while i >= 1 do
		if i > count then
			i = count
			if i < 1 then
				break
			end
		end

		local off = (i - 1) * STRIDE
		local target = targets[i]
		local goals = goalsList[i]
		local flags = buffer.readu32(numBuf, off + OFF_FLAGS)
		local kind = bit32.band(flags, KIND_MASK)

		if kind == 1 and target.Parent == nil then
			removeAt(i)
			i -= 1
			continue
		end

		local elapsedSinceStart = now - buffer.readf64(numBuf, off + OFF_START_TIME)
		local delay = buffer.readf32(numBuf, off + OFF_DELAY)
		if elapsedSinceStart < delay then
			i -= 1
			continue
		end

		local duration = buffer.readf32(numBuf, off + OFF_DURATION)
		local elapsed = elapsedSinceStart - delay
		local alpha = if duration > 0 then math.clamp(elapsed / duration, 0, 1) else 1
		local isRev = bit32.btest(flags, FLAG_IS_REVERSING)
		local effectiveAlpha = if isRev then (1 - alpha) else alpha
		local curved = TweenService:GetValue(effectiveAlpha, easingStyles[i], easingDirs[i])

		-- Flat stride-4 prop array: [key, startVal, goalVal, lerpTag, ...] (0 pairs(), 0 typeof() per frame)
		local props = startValuesList[i]

		if kind == 2 then
			local a = props[2]
			local b = props[3]
			local tag = props[4]
			local val: any
			if tag == LERP_NUM then
				val = a + (b - a) * curved
			elseif tag == LERP_METHOD then
				val = a:Lerp(b, curved)
			elseif tag == LERP_UDIM then
				val = UDim.new(a.Scale + (b.Scale - a.Scale) * curved, math.round(a.Offset + (b.Offset - a.Offset) * curved))
			elseif tag == LERP_KEYFRAMES then
				val = sampleKeyframes(b, curved, a)
			else
				val = if curved >= 0.5 then b else a
			end
			target.set(val)
		else
			for p = 1, #props, 4 do
				local k = props[p]
				local a = props[p + 1]
				local b = props[p + 2]
				local tag = props[p + 3]
				if tag == LERP_NUM then
					target[k] = a + (b - a) * curved
				elseif tag == LERP_METHOD then
					target[k] = a:Lerp(b, curved)
				elseif tag == LERP_UDIM then
					target[k] = UDim.new(a.Scale + (b.Scale - a.Scale) * curved, math.round(a.Offset + (b.Offset - a.Offset) * curved))
				elseif tag == LERP_KEYFRAMES then
					target[k] = sampleKeyframes(b, curved, a)
				else
					target[k] = if curved >= 0.5 then b else a
				end
			end
		end

		-- Guard against re-entrant cancel/removal inside target.set()
		if i > count or targets[i] ~= target or goalsList[i] ~= goals then
			i -= 1
			continue
		end

		local markers = markersList[i]
		local curRep = buffer.readu16(numBuf, off + OFF_CUR_REPEAT)
		if markers and not isRev then
			local firedMask = buffer.readu32(numBuf, off + OFF_MARKER_MASK)
			local bitIdx = 0
			for mi = 1, #markers, 2 do
				local bit = bit32.lshift(1, bitIdx)
				if not bit32.btest(firedMask, bit) and elapsed >= markers[mi] then
					firedMask = bit32.bor(firedMask, bit)
					buffer.writeu32(numBuf, off + OFF_MARKER_MASK, firedMask)
					spawnPooled(markers[mi + 1])
				end
				bitIdx += 1
			end
		end

		-- Guard against re-entrant cancel/removal inside marker callback
		if i > count or targets[i] ~= target or goalsList[i] ~= goals then
			i -= 1
			continue
		end

		if alpha >= 1 then
			local reverses = bit32.btest(flags, FLAG_REVERSES)
			if reverses and not isRev then
				-- Always play the reverse phase immediately (do not re-apply DelayTime)
				buffer.writef64(numBuf, off + OFF_START_TIME, now - delay)
				buffer.writeu32(numBuf, off + OFF_FLAGS, bit32.bor(flags, FLAG_IS_REVERSING))
			else
				local rep = buffer.readi16(numBuf, off + OFF_REPEAT)
				if rep == -1 or curRep < rep then
					buffer.writef64(numBuf, off + OFF_START_TIME, now)
					buffer.writeu16(numBuf, off + OFF_CUR_REPEAT, curRep + 1)
					if isRev then
						buffer.writeu32(numBuf, off + OFF_FLAGS, bit32.band(flags, bit32.bnot(FLAG_IS_REVERSING)))
					end
					buffer.writeu32(numBuf, off + OFF_MARKER_MASK, 0)
				else
					if markers and not isRev then
						local firedMask = buffer.readu32(numBuf, off + OFF_MARKER_MASK)
						local bitIdx = 0
						for mi = 1, #markers, 2 do
							local bit = bit32.lshift(1, bitIdx)
							if not bit32.btest(firedMask, bit) and markers[mi] <= duration + 0.01 then
								firedMask = bit32.bor(firedMask, bit)
								buffer.writeu32(numBuf, off + OFF_MARKER_MASK, firedMask)
								spawnPooled(markers[mi + 1])
							end
							bitIdx += 1
						end
					end
					if i <= count and targets[i] == target and goalsList[i] == goals then
						local cb = callbacks[i]
						removeAt(i)
						if cb then
							spawnPooled(cb)
						end
					end
				end
			end
		end

		i -= 1
	end

	if count == 0 and heartbeatConn then
		heartbeatConn:Disconnect()
		heartbeatConn = nil
	end
end

function Tween.keyframes(frames: { Keyframe }): Keyframes
	table.sort(frames, function(a, b)
		return a.Time < b.Time
	end)
	return { _isKeyframes = true, frames = frames }
end

function Tween.to(target: any, info: TweenInfo, goals: { [string]: any }, onComplete: (() -> ())?): TweenHandle
	local kind: number
	local normalizedGoals: { [string]: any }
	local flatProps: { any } = {}
	local pIdx = 0

	if typeof(target) == "Instance" then
		kind = 1
		normalizedGoals = goals
		for k, goalVal in pairs(goals) do
			local v = (target :: any)[k]
			local startVal = if v ~= nil then v else 0
			flatProps[pIdx + 1] = k
			flatProps[pIdx + 2] = startVal
			flatProps[pIdx + 3] = goalVal
			flatProps[pIdx + 4] = classifyLerp(startVal, goalVal)
			pIdx += 4
		end
	elseif type(target) == "table" and target._isState and type(target.set) == "function" then
		kind = 2
		local goalVal = if goals.value ~= nil then goals.value else goals.Value
		normalizedGoals = { value = goalVal }
		local startVal = target.peek()
		flatProps[1] = "value"
		flatProps[2] = startVal
		flatProps[3] = goalVal
		flatProps[4] = classifyLerp(startVal, goalVal)
	else
		kind = 3
		normalizedGoals = goals
		for k, goalVal in pairs(goals) do
			local v = target[k]
			local startVal = if v ~= nil then v else 0
			flatProps[pIdx + 1] = k
			flatProps[pIdx + 2] = startVal
			flatProps[pIdx + 3] = goalVal
			flatProps[pIdx + 4] = classifyLerp(startVal, goalVal)
			pIdx += 4
		end
	end

	-- Cancel overlapping tweens on the same target
	local i = count
	while i >= 1 do
		if targets[i] == target then
			local existing = goalsList[i]
			local overlaps = false
			for k in pairs(normalizedGoals) do
				if existing[k] ~= nil then
					overlaps = true
					break
				end
			end
			if overlaps then
				removeAt(i)
			end
		end
		i -= 1
	end

	local id = nextId
	nextId += 1
	count += 1
	local idx = count
	growBufferIfNeeded(idx)

	local off = (idx - 1) * STRIDE
	local buf = numBuf
	local flags = if info.Reverses then bit32.bor(kind, FLAG_REVERSES) else kind

	buffer.writef64(buf, off + OFF_START_TIME, os.clock())
	buffer.writef32(buf, off + OFF_DELAY, info.DelayTime)
	buffer.writef32(buf, off + OFF_DURATION, info.Time)
	buffer.writeu32(buf, off + OFF_ID, id)
	buffer.writei16(buf, off + OFF_REPEAT, info.RepeatCount)
	buffer.writeu16(buf, off + OFF_CUR_REPEAT, 0)
	buffer.writeu32(buf, off + OFF_FLAGS, flags)
	buffer.writeu32(buf, off + OFF_MARKER_MASK, 0)

	idToIndex[id] = idx
	targets[idx] = target
	easingStyles[idx] = info.EasingStyle
	easingDirs[idx] = info.EasingDirection
	goalsList[idx] = normalizedGoals
	startValuesList[idx] = flatProps
	callbacks[idx] = onComplete or false
	markersList[idx] = false
	markersFiredList[idx] = false

	if not heartbeatConn then
		heartbeatConn = RunService.Heartbeat:Connect(step)
	end

	local handle: TweenHandle = {} :: any

	function handle.cancel()
		local curIdx = idToIndex[id]
		if curIdx then
			removeAt(curIdx)
			if count == 0 and heartbeatConn then
				heartbeatConn:Disconnect()
				heartbeatConn = nil
			end
		end
	end

	function handle.onMarker(time: number, markerCb: () -> ()): TweenHandle
		local curIdx = idToIndex[id]
		if curIdx then
			local m = markersList[curIdx]
			if not m then
				m = {}
				markersList[curIdx] = m
			end
			local n = #m
			if n < 64 then
				m[n + 1] = time
				m[n + 2] = markerCb
			end
		end
		return handle
	end

	return handle
end

function Tween.batch(defs: { { target: any, info: TweenInfo, goals: { [string]: any } } }): { cancel: () -> () }
	local handles = table.create(#defs)
	for i = 1, #defs do
		local d = defs[i]
		handles[i] = Tween.to(d.target, d.info, d.goals)
	end
	return {
		cancel = function()
			for i = 1, #handles do
				handles[i].cancel()
			end
		end,
	}
end

Tween.lerp = lerp

return Tween
