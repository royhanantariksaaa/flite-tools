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

local COUNT_MASK = 0x3FFFFFFF
local FLAG_HAS_META = 0x40000000
local FLAG_CLEANING = 0x80000000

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
		return t
	end
	return Trove.new(capacity)
end

--[=[
	Cleans a Trove and returns it to the internal freelist pool for zero-alloc reuse.
]=]
function Trove.release(trove: Trove)
	trove:Clean()
	if poolCount < MAX_POOL_SIZE then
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
			if tag == nil then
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
			elseif tag == RENDER_STEP_MARKER then
				RunService:UnbindFromRenderStep(obj)
			else
				obj[tag](obj)
			end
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

return Trove
