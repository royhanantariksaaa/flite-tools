--!native
--!optimize 2
--[=[
	@module Promise

	VM-optimized, zero-dependency Promise for Flite & Roblox Luau.

	Luau VM optimizations used:
	1. Array-only struct (`table.create(6)`): zero hash-part allocation (16 B/slot vs 32 B LuaNode).
	2. Packed 32-bit `bit32` flags in slot `[1]`:
	     0x03 mask : status (0x00 Started, 0x01 Resolved, 0x02 Rejected, 0x03 Cancelled)
	     0x04 bit  : FLAG_MULTI (0 = single value inline in [2], zero `table.pack`; 1 = packed table)
	     0x08 bit  : FLAG_INLINE_WAIT (single yielded `thread` stored directly in [3], zero table/closure)
	     0x10 bit  : FLAG_INLINE_CANCEL (single cancel hook stored directly in [4], zero table)
	3. Coroutine thread pool (`freeThread`): recycles a single Luau thread for non-yielding callbacks.
	4. Zero-closure `:andThen`, `:catch`, `:finally`, and `:await`: flat stride-4 continuation buffer
	   `[child, onResolved, onRejected, mode]` + parent pointer in slot `[6]`.
]=]

local Promise = {}
Promise.__index = Promise

local STATUS_MASK = 0x03
local STATUS_STARTED = 0x00
local STATUS_RESOLVED = 0x01
local STATUS_REJECTED = 0x02
local STATUS_CANCELLED = 0x03

local FLAG_MULTI = 0x04
local FLAG_INLINE_WAIT = 0x08
local FLAG_INLINE_CANCEL = 0x10

-- Continuation modes stored in stride-4 handler array
local MODE_THEN = 0x01
local MODE_FINALLY = 0x02

-- Array-part slot indices (no string-key hash table ever allocated)
local F_FLAGS = 1
local F_VALUE = 2
local F_HANDLERS = 3
local F_CANCEL = 4
local F_THREAD = 5
local F_PARENT = 6

local STATUS_NAMES = {
	[STATUS_STARTED] = "Started",
	[STATUS_RESOLVED] = "Resolved",
	[STATUS_REJECTED] = "Rejected",
	[STATUS_CANCELLED] = "Cancelled",
}

Promise.Status = table.freeze({
	Started = "Started",
	Resolved = "Resolved",
	Rejected = "Rejected",
	Cancelled = "Cancelled",
})

export type Status = "Started" | "Resolved" | "Rejected" | "Cancelled"

export type Promise<T...> = {
	andThen: (self: any, onResolved: ((T...) -> ...any)?, onRejected: ((any) -> ...any)?) -> any,
	catch: (self: any, onRejected: (any) -> ...any) -> any,
	finally: (self: any, onFinally: (status: Status) -> ...any) -> any,
	timeout: (self: any, seconds: number, rejectionValue: any?) -> any,
	await: (self: any) -> (boolean, T...),
	expect: (self: any) -> T...,
	cancel: (self: any) -> (),
	getStatus: (self: any) -> Status,
}

-- === COROUTINE THREAD POOL (zero `lua_State` allocs for non-yielding callbacks) ===
local freeThread: thread? = nil

local function callPooled(fn: (...any) -> (), ...: any)
	local acquired = freeThread
	freeThread = nil
	fn(...)
	freeThread = acquired
end

local function threadRunner()
	while true do
		callPooled(coroutine.yield())
	end
end

local function spawnPooled(fn: (...any) -> (), ...: any): thread
	if not freeThread then
		freeThread = coroutine.create(threadRunner)
		coroutine.resume(freeThread :: thread)
	end
	local co = freeThread :: thread
	task.spawn(co, fn, ...)
	return co
end

-- === CORE INTERNALS ===
local function isPromise(value: any): boolean
	return type(value) == "table" and getmetatable(value) == Promise
end

Promise.is = isPromise

local function createNode(flags: number, parent: any?): any
	local node
	if parent ~= nil then
		node = table.create(6)
		node[F_PARENT] = parent
	else
		node = table.create(2)
	end
	node[F_FLAGS] = flags
	return setmetatable(node, Promise)
end

local resolveNode: (self: any, ...any) -> ()
local rejectNode: (self: any, ...any) -> ()

local function runContinuation(child: any, onResolved: any, onRejected: any, mode: number, parent: any)
	local pFlags = parent[F_FLAGS]
	local status = bit32.band(pFlags, STATUS_MASK)
	local isMulti = bit32.band(pFlags, FLAG_MULTI) ~= 0
	local val = parent[F_VALUE]

	if mode == MODE_FINALLY then
		if type(onResolved) == "function" then
			local ok, err = pcall(onResolved, STATUS_NAMES[status])
			if not ok then
				rejectNode(child, err)
				return
			end
		end
		if status == STATUS_RESOLVED then
			if isMulti then
				resolveNode(child, table.unpack(val, 1, val.n))
			else
				resolveNode(child, val)
			end
		elseif status == STATUS_REJECTED then
			if isMulti then
				rejectNode(child, table.unpack(val, 1, val.n))
			else
				rejectNode(child, val)
			end
		else
			child:cancel()
		end
		return
	end

	-- MODE_THEN
	if status == STATUS_RESOLVED then
		if type(onResolved) == "function" then
			local res
			if isMulti then
				res = table.pack(pcall(onResolved, table.unpack(val, 1, val.n)))
			else
				res = table.pack(pcall(onResolved, val))
			end
			if res[1] then
				resolveNode(child, table.unpack(res, 2, res.n))
			else
				rejectNode(child, res[2])
			end
		elseif isMulti then
			resolveNode(child, table.unpack(val, 1, val.n))
		else
			resolveNode(child, val)
		end
	elseif status == STATUS_REJECTED then
		if type(onRejected) == "function" then
			local res
			if isMulti then
				res = table.pack(pcall(onRejected, table.unpack(val, 1, val.n)))
			else
				res = table.pack(pcall(onRejected, val))
			end
			if res[1] then
				resolveNode(child, table.unpack(res, 2, res.n))
			else
				rejectNode(child, res[2])
			end
		elseif isMulti then
			rejectNode(child, table.unpack(val, 1, val.n))
		else
			rejectNode(child, val)
		end
	else
		child:cancel()
	end
end

local function wakeThread(co: thread, self: any)
	local flags = self[F_FLAGS]
	local status = bit32.band(flags, STATUS_MASK)
	local isMulti = bit32.band(flags, FLAG_MULTI) ~= 0
	local val = self[F_VALUE]
	if status == STATUS_RESOLVED then
		if isMulti then
			task.spawn(co, true, table.unpack(val, 1, val.n))
		else
			task.spawn(co, true, val)
		end
	elseif status == STATUS_REJECTED then
		if isMulti then
			task.spawn(co, false, table.unpack(val, 1, val.n))
		else
			task.spawn(co, false, val)
		end
	else
		task.spawn(co, false, "Cancelled")
	end
end

local function flushHandlers(self: any)
	local flags = self[F_FLAGS]
	local handlers = self[F_HANDLERS]
	if handlers == nil then
		return
	end
	self[F_HANDLERS] = nil

	-- Fast path: single inline awaiting coroutine (0 table allocations)
	if bit32.band(flags, FLAG_INLINE_WAIT) ~= 0 then
		wakeThread(handlers :: thread, self)
		return
	end

	-- Flat stride-4 buffer: [childOrThread, onResolved, onRejected, mode]
	local count = #handlers
	local i = 1
	while i <= count do
		local target = handlers[i]
		if type(target) == "thread" then
			wakeThread(target, self)
			i += 1
		else
			spawnPooled(runContinuation, target, handlers[i + 1], handlers[i + 2], handlers[i + 3], self)
			i += 4
		end
	end
end

local function settle(self: any, status: number, count: number, first: any, ...: any)
	local flags = self[F_FLAGS]
	if bit32.band(flags, STATUS_MASK) ~= STATUS_STARTED then
		return
	end
	if count > 1 then
		self[F_FLAGS] = bit32.bor(bit32.band(flags, bit32.bnot(STATUS_MASK)), status, FLAG_MULTI)
		self[F_VALUE] = table.pack(first, ...)
	else
		self[F_FLAGS] = bit32.bor(bit32.band(flags, bit32.bnot(STATUS_MASK)), status)
		self[F_VALUE] = first
	end
	self[F_THREAD] = nil
	self[F_CANCEL] = nil
	self[F_PARENT] = nil
	flushHandlers(self)
end

resolveNode = function(self: any, ...: any)
	if bit32.band(self[F_FLAGS], STATUS_MASK) ~= STATUS_STARTED then
		return
	end
	local count = select("#", ...)
	local first = select(1, ...)
	if count >= 1 and isPromise(first) then
		if first == self then
			settle(self, STATUS_REJECTED, 1, "Cannot resolve a Promise with itself")
			return
		end
		-- Chain directly onto inner Promise without allocating extra wrapper Promise
		local innerFlags = first[F_FLAGS]
		local innerStatus = bit32.band(innerFlags, STATUS_MASK)
		if innerStatus == STATUS_RESOLVED then
			if bit32.band(innerFlags, FLAG_MULTI) ~= 0 then
				local v = first[F_VALUE]
				resolveNode(self, table.unpack(v, 1, v.n))
			else
				resolveNode(self, first[F_VALUE])
			end
		elseif innerStatus == STATUS_REJECTED then
			if bit32.band(innerFlags, FLAG_MULTI) ~= 0 then
				local v = first[F_VALUE]
				rejectNode(self, table.unpack(v, 1, v.n))
			else
				rejectNode(self, first[F_VALUE])
			end
		elseif innerStatus == STATUS_CANCELLED then
			self:cancel()
		else
			self[F_PARENT] = first
			local h = first[F_HANDLERS]
			if bit32.band(innerFlags, FLAG_INLINE_WAIT) ~= 0 then
				first[F_FLAGS] = bit32.band(innerFlags, bit32.bnot(FLAG_INLINE_WAIT))
				first[F_HANDLERS] = { h, self, false, false, MODE_THEN }
			elseif h == nil then
				first[F_HANDLERS] = { self, false, false, MODE_THEN }
			else
				local n = #h
				h[n + 1] = self
				h[n + 2] = false
				h[n + 3] = false
				h[n + 4] = MODE_THEN
			end
		end
		return
	end
	settle(self, STATUS_RESOLVED, count, ...)
end

rejectNode = function(self: any, ...: any)
	if bit32.band(self[F_FLAGS], STATUS_MASK) ~= STATUS_STARTED then
		return
	end
	settle(self, STATUS_REJECTED, select("#", ...), ...)
end

local function attachContinuation(self: any, child: any, onResolved: any, onRejected: any, mode: number)
	local flags = self[F_FLAGS]
	if bit32.band(flags, STATUS_MASK) ~= STATUS_STARTED then
		spawnPooled(runContinuation, child, onResolved, onRejected, mode, self)
		return
	end
	-- Use `false` sentinel so the stride-4 buffer stays 100% dense (no nil holes breaking `#h`!)
	local r = onResolved or false
	local j = onRejected or false
	local h = self[F_HANDLERS]
	if bit32.band(flags, FLAG_INLINE_WAIT) ~= 0 then
		self[F_FLAGS] = bit32.band(flags, bit32.bnot(FLAG_INLINE_WAIT))
		self[F_HANDLERS] = { h, child, r, j, mode }
	elseif h == nil then
		self[F_HANDLERS] = { child, r, j, mode }
	else
		local n = #h
		h[n + 1] = child
		h[n + 2] = r
		h[n + 3] = j
		h[n + 4] = mode
	end
end

local function registerCancelHook(self: any, hook: (() -> ())?): boolean
	local flags = self[F_FLAGS]
	local status = bit32.band(flags, STATUS_MASK)
	if status == STATUS_CANCELLED then
		if hook then
			spawnPooled(hook)
		end
		return true
	end
	if hook and status == STATUS_STARTED then
		local existing = self[F_CANCEL]
		if existing == nil then
			self[F_FLAGS] = bit32.bor(flags, FLAG_INLINE_CANCEL)
			self[F_CANCEL] = hook
		elseif bit32.band(flags, FLAG_INLINE_CANCEL) ~= 0 then
			self[F_FLAGS] = bit32.band(flags, bit32.bnot(FLAG_INLINE_CANCEL))
			self[F_CANCEL] = { existing, hook }
		else
			table.insert(existing, hook)
		end
	end
	return false
end

local function runExecutor(self: any, executor: any, resolve: any, reject: any, onCancel: any)
	local ok, err = pcall(executor, resolve, reject, onCancel)
	self[F_THREAD] = nil
	if not ok and bit32.band(self[F_FLAGS], STATUS_MASK) == STATUS_STARTED then
		rejectNode(self, err)
	end
end

local function runTry0(self: any, fn: any)
	local res = table.pack(pcall(fn))
	self[F_THREAD] = nil
	if res[1] then
		resolveNode(self, table.unpack(res, 2, res.n))
	else
		rejectNode(self, res[2])
	end
end

local function runTryArgs(self: any, fn: any, args: any)
	local res = table.pack(pcall(fn, table.unpack(args, 1, args.n)))
	self[F_THREAD] = nil
	if res[1] then
		resolveNode(self, table.unpack(res, 2, res.n))
	else
		rejectNode(self, res[2])
	end
end

-- === STATIC CONSTRUCTORS ===
function Promise.new(executor: (resolve: (...any) -> (), reject: (...any) -> (), onCancel: ((() -> ()) -> boolean)) -> ()): any
	local self = createNode(STATUS_STARTED, nil)

	local function resolve(...)
		resolveNode(self, ...)
	end

	-- Arity-specialized closure elision via Luau VM debug.info(fn, "a"):
	-- skips allocating unused `reject` / `onCancel` closures when executor doesn't declare them.
	local reject: any = nil
	local onCancel: any = nil
	local needsAll = true
	if type(executor) == "function" then
		local nparams, isVararg = debug.info(executor, "a")
		if not isVararg then
			needsAll = false
			if nparams >= 2 then
				reject = function(...)
					rejectNode(self, ...)
				end
			end
			if nparams >= 3 then
				onCancel = function(hook: (() -> ())?): boolean
					return registerCancelHook(self, hook)
				end
			end
		end
	end
	if needsAll then
		reject = function(...)
			rejectNode(self, ...)
		end
		onCancel = function(hook: (() -> ())?): boolean
			return registerCancelHook(self, hook)
		end
	end

	local co = spawnPooled(runExecutor, self, executor, resolve, reject, onCancel)
	-- Only write F_THREAD (slot 4) if executor actually yielded, keeping sync nodes at 2 slots (80B)
	if bit32.band(self[F_FLAGS], STATUS_MASK) == STATUS_STARTED and co ~= freeThread then
		self[F_THREAD] = co
	end
	return self
end

function Promise.resolve(...: any): any
	local count = select("#", ...)
	local first = select(1, ...)
	if count >= 1 and isPromise(first) then
		return first
	end
	local node = table.create(2)
	if count > 1 then
		node[F_FLAGS] = bit32.bor(STATUS_RESOLVED, FLAG_MULTI)
		node[F_VALUE] = table.pack(...)
	else
		node[F_FLAGS] = STATUS_RESOLVED
		node[F_VALUE] = first
	end
	return setmetatable(node, Promise)
end

function Promise.reject(...: any): any
	local count = select("#", ...)
	local node = table.create(2)
	if count > 1 then
		node[F_FLAGS] = bit32.bor(STATUS_REJECTED, FLAG_MULTI)
		node[F_VALUE] = table.pack(...)
	else
		node[F_FLAGS] = STATUS_REJECTED
		node[F_VALUE] = select(1, ...)
	end
	return setmetatable(node, Promise)
end

function Promise.try(fn: (...any) -> ...any, ...: any): any
	local self = createNode(STATUS_STARTED, nil)
	local co
	if select("#", ...) == 0 then
		co = spawnPooled(runTry0, self, fn)
	else
		co = spawnPooled(runTryArgs, self, fn, table.pack(...))
	end
	if bit32.band(self[F_FLAGS], STATUS_MASK) == STATUS_STARTED and co ~= freeThread then
		self[F_THREAD] = co
	end
	return self
end

function Promise.delay(seconds: number): any
	local self = createNode(STATUS_STARTED, nil)
	local startTime = os.clock()
	local timer = task.delay(seconds, function()
		resolveNode(self, os.clock() - startTime)
	end)
	self[F_FLAGS] = bit32.bor(STATUS_STARTED, FLAG_INLINE_CANCEL)
	self[F_CANCEL] = function()
		pcall(task.cancel, timer)
	end
	return self
end

function Promise.all(promises: { any }): any
	local total = #promises
	if total == 0 then
		return Promise.resolve({})
	end
	local self = createNode(STATUS_STARTED, nil)
	local results = table.create(total)
	local remaining = total

	self[F_FLAGS] = bit32.bor(STATUS_STARTED, FLAG_INLINE_CANCEL)
	self[F_CANCEL] = function()
		for _, p in promises do
			if isPromise(p) then
				p:cancel()
			end
		end
	end

	local cancelAll: (() -> ())? = nil
	local function onAnyRejected(err)
		rejectNode(self, err)
	end

	for i = 1, total do
		local item = promises[i]
		if not isPromise(item) then
			results[i] = item
			remaining -= 1
			if remaining == 0 then
				resolveNode(self, results)
			end
		else
			if bit32.band(item[F_FLAGS], STATUS_MASK) == STATUS_CANCELLED then
				self:cancel()
				return self
			end
			if cancelAll == nil then
				cancelAll = function()
					self:cancel()
				end
			end
			local branch = item:andThen(function(val)
				results[i] = val
				remaining -= 1
				if remaining == 0 then
					resolveNode(self, results)
				end
			end, onAnyRejected)
			-- Reuse branch's inline cancel hook directly (0 extra :finally child Promise)
			branch[F_FLAGS] = bit32.bor(branch[F_FLAGS], FLAG_INLINE_CANCEL)
			branch[F_CANCEL] = cancelAll
		end
	end
	return self
end

function Promise.race(promises: { any }): any
	local self = createNode(STATUS_STARTED, nil)
	for i = 1, #promises do
		local item = promises[i]
		if not isPromise(item) then
			resolveNode(self, item)
			return self
		end
		attachContinuation(item, self, nil, nil, MODE_THEN)
	end
	return self
end

-- === INSTANCE METHODS (zero-closure hot paths) ===
function Promise:getStatus(): Status
	return STATUS_NAMES[bit32.band(self[F_FLAGS], STATUS_MASK)]
end

function Promise:cancel()
	local flags = self[F_FLAGS]
	if bit32.band(flags, STATUS_MASK) ~= STATUS_STARTED then
		return
	end
	self[F_FLAGS] = bit32.bor(bit32.band(flags, bit32.bnot(STATUS_MASK)), STATUS_CANCELLED)

	local cancelData = self[F_CANCEL]
	self[F_CANCEL] = nil
	if cancelData ~= nil then
		if bit32.band(flags, FLAG_INLINE_CANCEL) ~= 0 then
			pcall(cancelData)
		else
			for _, hook in cancelData do
				pcall(hook)
			end
		end
	end

	local thread = self[F_THREAD]
	self[F_THREAD] = nil
	if thread and thread ~= coroutine.running() then
		pcall(task.cancel, thread)
	end

	local parent = self[F_PARENT]
	self[F_PARENT] = nil
	if parent ~= nil then
		-- Only propagate cancel to parent if no other active sibling consumer remains
		local hasActiveSibling = bit32.band(parent[F_FLAGS], FLAG_INLINE_WAIT) ~= 0
		if not hasActiveSibling then
			local parentHandlers = parent[F_HANDLERS]
			if type(parentHandlers) == "table" then
				local idx = 1
				local n = #parentHandlers
				while idx <= n do
					local entry = parentHandlers[idx]
					if type(entry) == "thread" then
						-- Active :await() waiter on parent
						hasActiveSibling = true
						break
					else
						if entry ~= self and type(entry) == "table" and bit32.band(entry[F_FLAGS], STATUS_MASK) == STATUS_STARTED then
							hasActiveSibling = true
							break
						end
						idx += 4
					end
				end
			end
		end
		if not hasActiveSibling then
			parent:cancel()
		end
	end

	flushHandlers(self)
end

function Promise:andThen(onResolved: ((...any) -> ...any)?, onRejected: ((...any) -> ...any)?): any
	local child = createNode(STATUS_STARTED, self)
	attachContinuation(self, child, onResolved, onRejected, MODE_THEN)
	return child
end

function Promise:catch(onRejected: (...any) -> ...any): any
	local child = createNode(STATUS_STARTED, self)
	attachContinuation(self, child, nil, onRejected, MODE_THEN)
	return child
end

function Promise:finally(onFinally: (status: Status) -> ...any): any
	local child = createNode(STATUS_STARTED, self)
	attachContinuation(self, child, onFinally, nil, MODE_FINALLY)
	return child
end

function Promise:timeout(seconds: number, rejectionValue: any?): any
	if bit32.band(self[F_FLAGS], STATUS_MASK) ~= STATUS_STARTED then
		return self
	end
	local child = createNode(STATUS_STARTED, self)
	local timer = task.delay(seconds, function()
		-- Reject child BEFORE cancelling self so self:cancel() cannot overwrite child's status with Cancelled
		rejectNode(child, if rejectionValue ~= nil then rejectionValue else "TimedOut")
		self:cancel()
	end)
	child[F_FLAGS] = bit32.bor(STATUS_STARTED, FLAG_INLINE_CANCEL)
	child[F_CANCEL] = function()
		pcall(task.cancel, timer)
	end
	attachContinuation(self, child, function(...)
		pcall(task.cancel, timer)
		return ...
	end, function(...)
		pcall(task.cancel, timer)
		rejectNode(child, ...)
	end, MODE_THEN)
	return child
end

function Promise:await(): (boolean, ...any)
	local flags = self[F_FLAGS]
	local status = bit32.band(flags, STATUS_MASK)
	if status == STATUS_RESOLVED then
		if bit32.band(flags, FLAG_MULTI) ~= 0 then
			local v = self[F_VALUE]
			return true, table.unpack(v, 1, v.n)
		end
		return true, self[F_VALUE]
	elseif status == STATUS_REJECTED then
		if bit32.band(flags, FLAG_MULTI) ~= 0 then
			local v = self[F_VALUE]
			return false, table.unpack(v, 1, v.n)
		end
		return false, self[F_VALUE]
	elseif status == STATUS_CANCELLED then
		return false, "Cancelled"
	end

	-- Zero-closure, zero-table inline coroutine wait!
	local running = coroutine.running()
	local h = self[F_HANDLERS]
	if h == nil then
		self[F_FLAGS] = bit32.bor(flags, FLAG_INLINE_WAIT)
		self[F_HANDLERS] = running
	elseif bit32.band(flags, FLAG_INLINE_WAIT) ~= 0 then
		self[F_FLAGS] = bit32.band(flags, bit32.bnot(FLAG_INLINE_WAIT))
		self[F_HANDLERS] = { h, running }
	else
		h[#h + 1] = running
	end
	return coroutine.yield()
end

function Promise:expect(): ...any
	local results = table.pack(self:await())
	if not results[1] then
		error(results[2], 2)
	end
	return table.unpack(results, 2, results.n)
end

return Promise
