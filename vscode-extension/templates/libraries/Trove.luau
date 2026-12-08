--!native
--!optimize 2
--[=[
	@within Flite
	@module Trove

	Ultra-lightweight Luau VM-optimized cleanup container.
	- Single array-only table per Trove (0 hash nodes, 0 `_objects` sub-table).
	- Packed 32-bit header in `self[1]`:
	    bits  0..29 (0x3FFFFFFF) : tail index (starts at 1; entries live at 2..tail)
	    bit      30 (0x40000000) : FLAG_HAS_META (custom cleanup method / RenderStep tag)
	    bit      31 (0x80000000) : FLAG_CLEANING (re-entrancy guard)
	- Optional `Trove.new(capacity)` pre-allocation to eliminate array growth reallocs.
	- Bounded freelist pool (`Trove.acquire()` / `Trove.release()` / `trove:Release()`) for 0-alloc hot loops.
	- Zero wrapper table allocations on `:Add()` (1 slot per object in the 99.9% common path).
	- Zero closure allocations on `:BindToRenderStep()`.
	- C-level `table.find(self, obj, 2)` + O(1) swap-with-tail `:Remove()` / `:Pop()`.
	- Inlined hot-path LIFO `:Clean()` with error-safe draining (a throwing callback never bricks the Trove or leaks remaining items).
]=]

local RunService = game:GetService("RunService")

local COUNT_MASK = 0x1FFFFFFF
local FLAG_POOLED = 0x20000000
local FLAG_HAS_META = 0x40000000
local FLAG_CLEANING = 0x80000000
local ARENA_FREED_BIT = 0x80000000
local ARENA_HANDLE_MASK = 0x7FFFFFFF

-- Unique numeric sentinel for BindToRenderStep entries (cannot collide with method name strings)
local RENDER_STEP_MARKER = 1

-- Bounded freelist pool for zero-allocation hot-path Trove reuse
local MAX_POOL_SIZE = 128
local pool: { any } = table.create(MAX_POOL_SIZE)
local poolCount = 0

-- Weak-keyed side table ONLY touched when FLAG_HAS_META is set (0.1% of Troves)
local CUSTOM_META: { [any]: { [number]: any } } = setmetatable({} :: any, { __mode = "k" })

local Trove = {}
Trove.__index = Trove

export type Trove = typeof(setmetatable({} :: { any }, Trove))

local function cleanupTable(obj: any)
	local fn = obj.Destroy
	if type(fn) == "function" then
		fn(obj)
		return
	end
	fn = obj.Disconnect
	if type(fn) == "function" then
		fn(obj)
		return
	end
	fn = obj.cancel
	if type(fn) == "function" then
		fn(obj)
		return
	end
	fn = obj.destroy
	if type(fn) == "function" then
		fn(obj)
		return
	end
	fn = obj.disconnect
	if type(fn) == "function" then
		fn(obj)
		return
	end
	fn = obj.Clean
	if type(fn) == "function" then
		fn(obj)
		return
	end
	fn = obj.clean
	if type(fn) == "function" then
		fn(obj)
		return
	end
	fn = obj.Cancel
	if type(fn) == "function" then
		fn(obj)
	end
end

local function cleanupDefault(obj: any)
	local ty = type(obj)
	if ty == "function" then
		obj()
	elseif ty == "userdata" then
		local rbxType = typeof(obj)
		if rbxType == "RBXScriptConnection" then
			obj:Disconnect()
		elseif rbxType == "Instance" then
			obj:Destroy()
		end
	elseif ty == "table" then
		cleanupTable(obj)
	elseif ty == "thread" then
		if obj ~= coroutine.running() then
			pcall(task.cancel, obj)
		end
	end
end

local function cleanupWithTag(obj: any, tag: any)
	if tag == nil then
		cleanupDefault(obj)
	elseif tag == RENDER_STEP_MARKER then
		RunService:UnbindFromRenderStep(obj)
	else
		obj[tag](obj)
	end
end

--[=[
	Creates a new Trove. Allocates a single array-only table (no hash part).
	Pass optional `capacity` to pre-size the backing array and avoid growth reallocations.
]=]
function Trove.new(capacity: number?): Trove
	if capacity ~= nil and capacity > 0 then
		local t = table.create(capacity + 1)
		t[1] = 1
		return setmetatable(t :: any, Trove)
	end
	return setmetatable({ 1 } :: any, Trove)
end

--[=[
	Acquires a Trove from the internal freelist pool (0 allocations on hit),
	falling back to `Trove.new(capacity)` when the pool is empty.
]=]
function Trove.acquire(capacity: number?): Trove
	if poolCount > 0 then
		local t = pool[poolCount]
		pool[poolCount] = nil
		poolCount -= 1
		t[1] = bit32.band(t[1], bit32.bnot(FLAG_POOLED))
		return t
	end
	return Trove.new(capacity)
end

--[=[
	Cleans a Trove and returns it to the internal freelist pool for zero-alloc reuse.
]=]
function Trove.release(trove: Trove)
	if bit32.btest(trove[1], FLAG_POOLED) then
		return
	end
	trove:Clean()
	if poolCount < MAX_POOL_SIZE then
		trove[1] = bit32.bor(trove[1], FLAG_POOLED)
		poolCount += 1
		pool[poolCount] = trove
	end
end

--[=[
	Returns the number of tracked objects in the Trove.
]=]
function Trove:Size(): number
	return bit32.band(self[1], COUNT_MASK) - 1
end

--[=[
	Returns true if the Trove has no tracked objects.
]=]
function Trove:IsEmpty(): boolean
	return bit32.band(self[1], COUNT_MASK) <= 1
end

--[=[
	Adds an object to the Trove and returns it.
	Optionally accepts a custom cleanup method name (e.g. `"Release"`).
]=]
function Trove:Add(obj: any, cleanupMethod: string?): any
	if obj == nil then
		return nil
	end
	local h = self[1]
	if bit32.btest(h, FLAG_CLEANING) then
		error("Cannot call trove:Add() while cleaning", 2)
	end
	local idx = bit32.band(h, COUNT_MASK) + 1
	self[idx] = obj
	if cleanupMethod ~= nil then
		local meta = CUSTOM_META[self]
		if meta == nil then
			meta = {}
			CUSTOM_META[self] = meta
			h = bit32.bor(h, FLAG_HAS_META)
		end
		meta[idx] = cleanupMethod
	end
	self[1] = h + 1
	return obj
end

--[=[
	Connects a function to a signal (RBXScriptSignal or custom signal with `:Connect`/`:connect`)
	and adds the resulting connection to the Trove.
]=]
function Trove:Connect(signal: any, fn: (...any) -> ()): any
	local connect = signal.Connect
	local conn = if type(connect) == "function" then connect(signal, fn) else signal:connect(fn)
	return self:Add(conn)
end

--[=[
	Binds a function to RunService:BindToRenderStep and unbinds it on Clean (0 closure allocs).
]=]
function Trove:BindToRenderStep(name: string, priority: number, fn: (dt: number) -> ())
	local h = self[1]
	if bit32.btest(h, FLAG_CLEANING) then
		error("Cannot call trove:BindToRenderStep() while cleaning", 2)
	end
	RunService:BindToRenderStep(name, priority, fn)
	local idx = bit32.band(h, COUNT_MASK) + 1
	self[idx] = name
	local meta = CUSTOM_META[self]
	if meta == nil then
		meta = {}
		CUSTOM_META[self] = meta
		h = bit32.bor(h, FLAG_HAS_META)
	end
	meta[idx] = RENDER_STEP_MARKER
	self[1] = h + 1
end

--[=[
	Clones an Instance and adds the clone to the Trove.
]=]
function Trove:Clone(instance: Instance): Instance
	return self:Add(instance:Clone())
end

--[=[
	Constructs an object from a class table (`class.new(...)`) or constructor function (`class(...)`)
	and adds it to the Trove.
]=]
function Trove:Construct(class: any, ...: any): any
	local obj = if type(class) == "table" then class.new(...) else class(...)
	return self:Add(obj)
end

--[=[
	Adds a Promise to the Trove. Cancels it on Clean, and auto-detaches it when settled.
]=]
function Trove:AddPromise(promise: any): any
	if type(promise) ~= "table" then
		error("Expected a Promise table", 2)
	end
	if type(promise.getStatus) == "function" and promise:getStatus() ~= "Started" then
		return promise
	end
	self:Add(promise)
	if type(promise.finally) == "function" then
		promise:finally(function()
			self:Pop(promise)
		end)
	end
	return promise
end

--[=[
	Attaches the Trove to an Instance so the Trove cleans itself when the Instance is destroyed.
]=]
function Trove:AttachToInstance(instance: Instance): RBXScriptConnection
	return self:Add(instance.Destroying:Connect(function()
		self:Destroy()
	end))
end

--[=[
	Creates a child Trove owned by this Trove.
]=]
function Trove:Extend(capacity: number?): Trove
	return self:Add(Trove.new(capacity))
end

--[=[
	Detaches an object from the Trove WITHOUT cleaning it (C-level `table.find` + O(1) swap-with-tail).
	Returns true if the object was found and removed.
]=]
function Trove:Pop(obj: any): boolean
	if obj == nil then
		return false
	end
	local h = self[1]
	if bit32.btest(h, FLAG_CLEANING) then
		return false
	end
	local idx = table.find(self, obj, 2)
	if idx == nil then
		return false
	end
	local tail = bit32.band(h, COUNT_MASK)
	if idx ~= tail then
		self[idx] = self[tail]
	end
	self[tail] = nil
	if bit32.btest(h, FLAG_HAS_META) then
		local meta = CUSTOM_META[self]
		if meta ~= nil then
			if idx ~= tail then
				meta[idx] = meta[tail]
			end
			meta[tail] = nil
		end
	end
	self[1] = h - 1
	return true
end

--[=[
	Removes an object from the Trove AND cleans it up immediately (C-level `table.find` + O(1) swap-with-tail).
	Returns true if the object was found and cleaned.
]=]
function Trove:Remove(obj: any): boolean
	if obj == nil then
		return false
	end
	local h = self[1]
	if bit32.btest(h, FLAG_CLEANING) then
		return false
	end
	local idx = table.find(self, obj, 2)
	if idx == nil then
		return false
	end
	local tail = bit32.band(h, COUNT_MASK)
	local tag = nil
	if bit32.btest(h, FLAG_HAS_META) then
		local meta = CUSTOM_META[self]
		if meta ~= nil then
			tag = meta[idx]
			if idx ~= tail then
				meta[idx] = meta[tail]
			end
			meta[tail] = nil
		end
	end
	if idx ~= tail then
		self[idx] = self[tail]
	end
	self[tail] = nil
	self[1] = h - 1
	cleanupWithTag(obj, tag)
	return true
end

local function drainFast(self: any, tail: number)
	for i = tail, 2, -1 do
		local obj = self[i]
		if obj ~= nil then
			self[i] = nil
			local ty = type(obj)
			if ty == "function" then
				obj()
			elseif ty == "userdata" then
				local rbxType = typeof(obj)
				if rbxType == "RBXScriptConnection" then
					obj:Disconnect()
				elseif rbxType == "Instance" then
					obj:Destroy()
				end
			elseif ty == "table" then
				cleanupTable(obj)
			elseif ty == "thread" and obj ~= coroutine.running() then
				pcall(task.cancel, obj)
			end
		end
	end
end

local function drainMeta(self: any, meta: { [number]: any }?, tail: number)
	for i = tail, 2, -1 do
		local obj = self[i]
		if obj ~= nil then
			self[i] = nil
			local tag = if meta ~= nil then meta[i] else nil
			cleanupWithTag(obj, tag)
		end
	end
end

--[=[
	Cleans up all tracked objects in LIFO order and resets the Trove for reuse.
	Zero closures allocated; error-safe: if a cleanup callback throws, all remaining
	items still clean and the Trove resets cleanly before re-throwing the first error.
]=]
function Trove:Clean()
	local h = self[1]
	if bit32.btest(h, FLAG_CLEANING) then
		return
	end
	local tail = bit32.band(h, COUNT_MASK)
	if tail <= 1 then
		return
	end

	self[1] = bit32.bor(h, FLAG_CLEANING)

	local firstErr: any = nil
	if bit32.btest(h, FLAG_HAS_META) then
		local meta = CUSTOM_META[self]
		CUSTOM_META[self] = nil
		while true do
			local ok, err = pcall(drainMeta, self, meta, tail)
			if ok then
				break
			end
			if firstErr == nil then
				firstErr = err
			end
		end
	else
		while true do
			local ok, err = pcall(drainFast, self, tail)
			if ok then
				break
			end
			if firstErr == nil then
				firstErr = err
			end
		end
	end

	self[1] = 1

	if firstErr ~= nil then
		error(firstErr, 2)
	end
end

Trove.Destroy = Trove.Clean
Trove.Release = Trove.release

-- ============================================================================
-- ZERO-TABLE BUFFER-BACKED HANDLE ARENA (4 bytes per Trove, 0 GC edges)
--   headBuf : raw u32 buffer (4B/handle) -> head slot index (or intrusive free-handle next)
--   nextBuf : raw u32 buffer (4B/slot)   -> bits 0..27: next slot | bits 28..31: cached 4-bit kind
--   slotObjs: single shared flat array   -> 1 GC object total for all arena Troves
-- ============================================================================
local ARENA_NEXT_MASK = 0x0FFFFFFF
local KIND_FN = 0x10000000
local KIND_CONN = 0x20000000
local KIND_INST = 0x30000000
local KIND_TABLE = 0x40000000
local KIND_THREAD = 0x50000000

local headBuf: buffer? = nil
local headCap = 0
local headTop = 0
local freeHandleHead = 0

local nextBuf: buffer? = nil
local slotCap = 0
local slotTop = 0
local freeSlotHead = 0
local slotObjs: { any } = {}

local function growHeads()
	local newCap = if headCap == 0 then 256 else headCap * 2
	local newBuf = buffer.create(newCap * 4)
	if headBuf ~= nil then
		buffer.copy(newBuf, 0, headBuf, 0, headCap * 4)
	end
	headBuf = newBuf
	headCap = newCap
end

local function growSlots()
	local newCap = if slotCap == 0 then 512 else slotCap * 2
	local newBuf = buffer.create(newCap * 4)
	if nextBuf ~= nil then
		buffer.copy(newBuf, 0, nextBuf, 0, slotCap * 4)
	end
	nextBuf = newBuf
	slotCap = newCap
end

--[=[
	Creates a zero-table Trove handle (a primitive integer; 4 bytes in `headBuf`, 0 GC objects).
]=]
function Trove.create(): number
	if freeHandleHead ~= 0 then
		local h = freeHandleHead
		local off = (h - 1) * 4
		freeHandleHead = bit32.band(buffer.readu32(headBuf :: buffer, off), ARENA_HANDLE_MASK)
		buffer.writeu32(headBuf :: buffer, off, 0)
		return h
	end
	local h = headTop + 1
	if h > headCap then
		growHeads()
	end
	headTop = h
	return h
end

--[=[
	Adds an object to an arena Trove handle. Caches the object's 4-bit type tag into
	the upper nibble (`0xF0000000`) of the intrusive `nextBuf` pointer so `Trove.clean`
	dispatches on raw integers without calling `type()` or `typeof()`.
]=]
function Trove.add(handle: number, obj: any): any
	if obj == nil then
		return nil
	end
	local kind = 0
	local ty = type(obj)
	if ty == "function" then
		kind = KIND_FN
	elseif ty == "userdata" then
		local rbxType = typeof(obj)
		if rbxType == "RBXScriptConnection" then
			kind = KIND_CONN
		elseif rbxType == "Instance" then
			kind = KIND_INST
		end
	elseif ty == "table" then
		kind = KIND_TABLE
	elseif ty == "thread" then
		kind = KIND_THREAD
	end

	if headBuf == nil then
		return nil
	end
	local hOff = (handle - 1) * 4
	local prevHead = buffer.readu32(headBuf :: buffer, hOff)
	if bit32.btest(prevHead, ARENA_FREED_BIT) then
		return nil
	end

	local slot: number
	if freeSlotHead ~= 0 then
		slot = freeSlotHead
		freeSlotHead = buffer.readu32(nextBuf :: buffer, (slot - 1) * 4)
	else
		slot = slotTop + 1
		if slot > slotCap then
			growSlots()
		end
		slotTop = slot
	end

	buffer.writeu32(headBuf :: buffer, hOff, slot)
	buffer.writeu32(nextBuf :: buffer, (slot - 1) * 4, bit32.bor(prevHead, kind))
	slotObjs[slot] = obj
	return obj
end

local curArenaSlot = 0

local function drainArenaStep()
	while curArenaSlot ~= 0 do
		-- Read nextBuf dynamically on each iteration in case a callback grows the arena
		local slot = curArenaSlot
		local nb = nextBuf :: buffer
		local off = (slot - 1) * 4
		local word = buffer.readu32(nb, off)
		local nextSlot = bit32.band(word, ARENA_NEXT_MASK)
		local kind = bit32.band(word, 0xF0000000)
		local obj = slotObjs[slot]
		slotObjs[slot] = nil
		-- Push slot onto intrusive freelist immediately before invoking callback
		buffer.writeu32(nb, off, freeSlotHead)
		freeSlotHead = slot
		curArenaSlot = nextSlot

		if obj ~= nil then
			if kind == KIND_FN then
				obj()
			elseif kind == KIND_CONN then
				obj:Disconnect()
			elseif kind == KIND_INST then
				obj:Destroy()
			elseif kind == KIND_TABLE then
				cleanupTable(obj)
			elseif kind == KIND_THREAD and obj ~= coroutine.running() then
				pcall(task.cancel, obj)
			end
		end
	end
end

local function drainArena(headSlot: number)
	-- Save/restore cursor so re-entrant Trove.clean/destroy inside a callback is 100% safe with 0 closures
	local savedSlot = curArenaSlot
	curArenaSlot = headSlot
	while curArenaSlot ~= 0 do
		local ok, err = pcall(drainArenaStep)
		if not ok then
			warn("[Trove] Arena cleanup error:", err)
		end
	end
	curArenaSlot = savedSlot
end

--[=[
	Cleans all objects attached to an arena Trove handle in LIFO order (zero `type`/`typeof` calls).
]=]
function Trove.clean(handle: number)
	if headBuf == nil then
		return
	end
	local hOff = (handle - 1) * 4
	local headSlot = buffer.readu32(headBuf, hOff)
	if headSlot == 0 or bit32.btest(headSlot, ARENA_FREED_BIT) then
		return
	end
	buffer.writeu32(headBuf, hOff, 0)
	drainArena(headSlot)
end

--[=[
	Cleans an arena Trove handle and recycles its handle ID via the intrusive freelist.
]=]
function Trove.destroy(handle: number)
	if headBuf == nil then
		return
	end
	local hOff = (handle - 1) * 4
	local headSlot = buffer.readu32(headBuf, hOff)
	if bit32.btest(headSlot, ARENA_FREED_BIT) then
		return
	end
	buffer.writeu32(headBuf, hOff, bit32.bor(freeHandleHead, ARENA_FREED_BIT))
	freeHandleHead = handle
	if headSlot ~= 0 then
		drainArena(headSlot)
	end
end

return Trove
