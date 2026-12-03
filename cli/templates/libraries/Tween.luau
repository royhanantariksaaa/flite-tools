--!native
--!optimize 2
--!strict
--[=[
	Tween.luau — Fast SoA Tween Scheduler (O(1) swap-remove, zero per-frame pcall)
	Supports Roblox Instances, plain tables, and UI.luau reactive State objects.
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

-- Parallel Structure-of-Arrays (SoA) storage
local count = 0
local nextId = 1
local idToIndex: { [number]: number } = {}

local ids: { number } = {}
local targets: { any } = {}
local targetKinds: { number } = {} -- 1 = Instance, 2 = UI.State, 3 = table
local startTimes: { number } = {}
local delays: { number } = {}
local durations: { number } = {}
local easingStyles: { Enum.EasingStyle } = {}
local easingDirs: { Enum.EasingDirection } = {}
local goalsList: { { [string]: any } } = {}
local startValuesList: { { [string]: any } } = {}
local callbacks: { any } = {}
local markersList: { any } = {}
local markersFiredList: { any } = {}
local repeatCounts: { number } = {}
local reversesList: { boolean } = {}
local currentRepeats: { number } = {}
local isReversingList: { boolean } = {}

local heartbeatConn: RBXScriptConnection? = nil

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

-- O(1) swap-remove across all parallel arrays
local function removeAt(i: number)
	local removedId = ids[i]
	idToIndex[removedId] = nil

	local last = count
	if i ~= last then
		local movedId = ids[last]
		ids[i] = movedId
		idToIndex[movedId] = i
		targets[i] = targets[last]
		targetKinds[i] = targetKinds[last]
		startTimes[i] = startTimes[last]
		delays[i] = delays[last]
		durations[i] = durations[last]
		easingStyles[i] = easingStyles[last]
		easingDirs[i] = easingDirs[last]
		goalsList[i] = goalsList[last]
		startValuesList[i] = startValuesList[last]
		callbacks[i] = callbacks[last]
		markersList[i] = markersList[last]
		markersFiredList[i] = markersFiredList[last]
		repeatCounts[i] = repeatCounts[last]
		reversesList[i] = reversesList[last]
		currentRepeats[i] = currentRepeats[last]
		isReversingList[i] = isReversingList[last]
	end

	ids[last] = nil :: any
	targets[last] = nil
	targetKinds[last] = nil :: any
	startTimes[last] = nil :: any
	delays[last] = nil :: any
	durations[last] = nil :: any
	easingStyles[last] = nil :: any
	easingDirs[last] = nil :: any
	goalsList[last] = nil :: any
	startValuesList[last] = nil :: any
	callbacks[last] = nil
	markersList[last] = nil
	markersFiredList[last] = nil
	repeatCounts[last] = nil :: any
	reversesList[last] = nil :: any
	currentRepeats[last] = nil :: any
	isReversingList[last] = nil :: any
	count = last - 1
end

local function step()
	local now = os.clock()
	local i = count
	while i >= 1 do
		local target = targets[i]
		local kind = targetKinds[i]

		if kind == 1 and target.Parent == nil then
			removeAt(i)
			i -= 1
			continue
		end

		local elapsedSinceStart = now - startTimes[i]
		local delay = delays[i]
		if elapsedSinceStart < delay then
			i -= 1
			continue
		end

		local duration = durations[i]
		local elapsed = elapsedSinceStart - delay
		local alpha = if duration > 0 then math.clamp(elapsed / duration, 0, 1) else 1
		local isRev = isReversingList[i]
		local effectiveAlpha = if isRev then (1 - alpha) else alpha
		local curved = TweenService:GetValue(effectiveAlpha, easingStyles[i], easingDirs[i])

		local goals = goalsList[i]
		local starts = startValuesList[i]

		if kind == 2 then
			local goal = goals.value
			local val = if type(goal) == "table" and goal._isKeyframes
				then sampleKeyframes(goal, curved, starts.value)
				else lerp(starts.value, goal, curved)
			target.set(val)
		else
			for k, goal in pairs(goals) do
				local val = if type(goal) == "table" and goal._isKeyframes
					then sampleKeyframes(goal, curved, starts[k])
					else lerp(starts[k], goal, curved)
				target[k] = val
			end
		end

		local markers = markersList[i]
		if markers and not isRev and currentRepeats[i] == 0 then
			local fired = markersFiredList[i]
			for tMark, cb in pairs(markers) do
				if not fired[tMark] and elapsed >= tMark then
					fired[tMark] = true
					task.spawn(cb)
				end
			end
		end

		if alpha >= 1 then
			local rep = repeatCounts[i]
			local curRep = currentRepeats[i]
			if rep == -1 or curRep < rep then
				startTimes[i] = now
				currentRepeats[i] = curRep + 1
				if reversesList[i] then
					isReversingList[i] = not isRev
				elseif markersFiredList[i] then
					table.clear(markersFiredList[i])
				end
			else
				if markers and not isRev then
					local fired = markersFiredList[i]
					for tMark, cb in pairs(markers) do
						if not fired[tMark] and tMark <= duration + 0.01 then
							fired[tMark] = true
							task.spawn(cb)
						end
					end
				end
				local cb = callbacks[i]
				removeAt(i)
				if cb then
					task.spawn(cb)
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
	local startVals: { [string]: any } = {}

	if typeof(target) == "Instance" then
		kind = 1
		normalizedGoals = goals
		for k in pairs(goals) do
			local v = (target :: any)[k]
			startVals[k] = if v ~= nil then v else 0
		end
	elseif type(target) == "table" and target._isState and type(target.set) == "function" then
		kind = 2
		local goalVal = if goals.value ~= nil then goals.value else goals.Value
		normalizedGoals = { value = goalVal }
		startVals.value = target.peek()
	else
		kind = 3
		normalizedGoals = goals
		for k in pairs(goals) do
			local v = target[k]
			startVals[k] = if v ~= nil then v else 0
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

	idToIndex[id] = idx
	ids[idx] = id
	targets[idx] = target
	targetKinds[idx] = kind
	startTimes[idx] = os.clock()
	delays[idx] = info.DelayTime
	durations[idx] = info.Time
	easingStyles[idx] = info.EasingStyle
	easingDirs[idx] = info.EasingDirection
	goalsList[idx] = normalizedGoals
	startValuesList[idx] = startVals
	callbacks[idx] = onComplete or false
	markersList[idx] = false
	markersFiredList[idx] = false
	repeatCounts[idx] = info.RepeatCount
	reversesList[idx] = info.Reverses
	currentRepeats[idx] = 0
	isReversingList[idx] = false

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
				markersFiredList[curIdx] = {}
			end
			m[time] = markerCb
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
