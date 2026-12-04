--!native
--!optimize 2
--[=[
	@module Promise

	Ultra-lightweight, zero-dependency Promise implementation for Flite & Roblox Luau.
	Supports multi-value resolution, Promise unwrapping, cancellation, timeouts,
	andThen/catch/finally, await/expect, Promise.try, delay, all, and race.
]=]

local Promise = {}
Promise.__index = Promise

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

local function isPromise(value: any): boolean
	return type(value) == "table" and getmetatable(value) == Promise
end

Promise.is = isPromise

local function packValues(...: any): { n: number, [number]: any }
	return table.pack(...)
end

local function createBlank(): any
	return setmetatable({
		_status = Promise.Status.Started,
		_values = nil,
		_handlers = nil,
		_cancelHooks = nil,
		_thread = nil,
	}, Promise)
end

local function flush(self: any)
	local handlers = self._handlers
	if not handlers then
		return
	end
	self._handlers = nil
	for _, fn in handlers do
		task.spawn(fn)
	end
end

local function settle(self: any, status: Status, values: { n: number, [number]: any })
	if self._status ~= Promise.Status.Started then
		return
	end
	self._status = status
	self._values = values
	self._thread = nil
	self._cancelHooks = nil
	flush(self)
end

local function resolveInternal(self: any, ...: any)
	if self._status ~= Promise.Status.Started then
		return
	end
	local first = select(1, ...)
	if isPromise(first) then
		if first == self then
			settle(self, Promise.Status.Rejected, packValues("Cannot resolve a Promise with itself"))
			return
		end
		first:andThen(function(...)
			resolveInternal(self, ...)
		end, function(...)
			settle(self, Promise.Status.Rejected, packValues(...))
		end)
		return
	end
	settle(self, Promise.Status.Resolved, packValues(...))
end

local function rejectInternal(self: any, ...: any)
	if self._status ~= Promise.Status.Started then
		return
	end
	settle(self, Promise.Status.Rejected, packValues(...))
end

local function queueHandler(self: any, fn: () -> ())
	if self._status ~= Promise.Status.Started then
		task.spawn(fn)
		return
	end
	if not self._handlers then
		self._handlers = { fn }
	else
		table.insert(self._handlers, fn)
	end
end

function Promise.new(executor: (resolve: (...any) -> (), reject: (...any) -> (), onCancel: ((() -> ()) -> boolean)) -> ()): any
	local self = createBlank()

	local function resolve(...)
		resolveInternal(self, ...)
	end

	local function reject(...)
		rejectInternal(self, ...)
	end

	local function onCancel(hook: (() -> ())?): boolean
		if self._status == Promise.Status.Cancelled then
			if hook then
				task.spawn(hook)
			end
			return true
		end
		if hook and self._status == Promise.Status.Started then
			if not self._cancelHooks then
				self._cancelHooks = { hook }
			else
				table.insert(self._cancelHooks, hook)
			end
		end
		return false
	end

	self._thread = task.spawn(function()
		local ok, err = pcall(executor, resolve, reject, onCancel)
		if not ok and self._status == Promise.Status.Started then
			rejectInternal(self, err)
		end
	end)

	return self
end

function Promise.resolve(...: any): any
	local first = select(1, ...)
	if isPromise(first) then
		return first
	end
	local self = createBlank()
	self._status = Promise.Status.Resolved
	self._values = packValues(...)
	return self
end

function Promise.reject(...: any): any
	local self = createBlank()
	self._status = Promise.Status.Rejected
	self._values = packValues(...)
	return self
end

function Promise.try(fn: (...any) -> ...any, ...: any): any
	local args = packValues(...)
	return Promise.new(function(resolve, reject)
		local results = packValues(pcall(fn, table.unpack(args, 1, args.n)))
		if results[1] then
			resolve(table.unpack(results, 2, results.n))
		else
			reject(results[2])
		end
	end)
end

function Promise.delay(seconds: number): any
	return Promise.new(function(resolve, _reject, onCancel)
		local startTime = os.clock()
		local timer = task.delay(seconds, function()
			resolve(os.clock() - startTime)
		end)
		onCancel(function()
			pcall(task.cancel, timer)
		end)
	end)
end

function Promise.all(promises: { any }): any
	local total = #promises
	if total == 0 then
		return Promise.resolve({})
	end
	return Promise.new(function(resolve, reject, onCancel)
		local results = table.create(total)
		local remaining = total
		onCancel(function()
			for _, p in promises do
				if isPromise(p) then
					p:cancel()
				end
			end
		end)
		for i, item in promises do
			local p = if isPromise(item) then item else Promise.resolve(item)
			p:andThen(function(val)
				results[i] = val
				remaining -= 1
				if remaining == 0 then
					resolve(results)
				end
			end, function(err)
				reject(err)
			end)
		end
	end)
end

function Promise.race(promises: { any }): any
	return Promise.new(function(resolve, reject)
		for _, item in promises do
			local p = if isPromise(item) then item else Promise.resolve(item)
			p:andThen(resolve, reject)
		end
	end)
end

function Promise:getStatus(): Status
	return self._status
end

function Promise:cancel()
	if self._status ~= Promise.Status.Started then
		return
	end
	self._status = Promise.Status.Cancelled
	local hooks = self._cancelHooks
	self._cancelHooks = nil
	if hooks then
		for _, hook in hooks do
			pcall(hook)
		end
	end
	local thread = self._thread
	self._thread = nil
	if thread and thread ~= coroutine.running() then
		pcall(task.cancel, thread)
	end
	flush(self)
end

function Promise:andThen(onResolved: ((...any) -> ...any)?, onRejected: ((...any) -> ...any)?): any
	return Promise.new(function(resolve, reject, onCancel)
		onCancel(function()
			self:cancel()
		end)
		queueHandler(self, function()
			local status = self._status
			local values = self._values
			if status == Promise.Status.Resolved then
				if type(onResolved) == "function" then
					local res = packValues(pcall(onResolved, table.unpack(values, 1, values.n)))
					if res[1] then
						resolve(table.unpack(res, 2, res.n))
					else
						reject(res[2])
					end
				else
					resolve(table.unpack(values, 1, values.n))
				end
			elseif status == Promise.Status.Rejected then
				if type(onRejected) == "function" then
					local res = packValues(pcall(onRejected, table.unpack(values, 1, values.n)))
					if res[1] then
						resolve(table.unpack(res, 2, res.n))
					else
						reject(res[2])
					end
				else
					reject(table.unpack(values, 1, values.n))
				end
			end
		end)
	end)
end

function Promise:catch(onRejected: (...any) -> ...any): any
	return self:andThen(nil, onRejected)
end

function Promise:finally(onFinally: (status: Status) -> ...any): any
	return Promise.new(function(resolve, reject)
		queueHandler(self, function()
			local status = self._status
			local values = self._values
			if type(onFinally) == "function" then
				local ok, err = pcall(onFinally, status)
				if not ok then
					reject(err)
					return
				end
			end
			if status == Promise.Status.Resolved then
				resolve(table.unpack(values, 1, values.n))
			elseif status == Promise.Status.Rejected then
				reject(table.unpack(values, 1, values.n))
			end
		end)
	end)
end

function Promise:timeout(seconds: number, rejectionValue: any?): any
	if self._status ~= Promise.Status.Started then
		return self
	end
	return Promise.new(function(resolve, reject, onCancel)
		local timer = task.delay(seconds, function()
			self:cancel()
			reject(if rejectionValue ~= nil then rejectionValue else "TimedOut")
		end)
		onCancel(function()
			pcall(task.cancel, timer)
			self:cancel()
		end)
		self:andThen(function(...)
			pcall(task.cancel, timer)
			resolve(...)
		end, function(...)
			pcall(task.cancel, timer)
			reject(...)
		end)
	end)
end

function Promise:await(): (boolean, ...any)
	local status = self._status
	if status == Promise.Status.Resolved then
		return true, table.unpack(self._values, 1, self._values.n)
	elseif status == Promise.Status.Rejected then
		return false, table.unpack(self._values, 1, self._values.n)
	elseif status == Promise.Status.Cancelled then
		return false, "Cancelled"
	end

	local running = coroutine.running()
	queueHandler(self, function()
		if self._status == Promise.Status.Resolved then
			task.spawn(running, true, table.unpack(self._values, 1, self._values.n))
		elseif self._status == Promise.Status.Rejected then
			task.spawn(running, false, table.unpack(self._values, 1, self._values.n))
		else
			task.spawn(running, false, "Cancelled")
		end
	end)
	return coroutine.yield()
end

function Promise:expect(): ...any
	local results = packValues(self:await())
	if not results[1] then
		error(results[2], 2)
	end
	return table.unpack(results, 2, results.n)
end

return Promise
