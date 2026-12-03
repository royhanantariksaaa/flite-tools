--!strict
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local RunService = game:GetService("RunService")

local IS_SERVER = RunService:IsServer()
local REMOTES_FOLDER_NAME = "Remotes"

local function getOrCreate(parent: Instance, name: string, className: string): any
	if IS_SERVER then
		local existing = parent:FindFirstChild(name)
		if existing and existing:IsA(className) then
			return existing
		end
		local inst = Instance.new(className :: any)
		inst.Name = name
		inst.Parent = parent
		return inst
	end
	return parent:WaitForChild(name)
end

local function getRemotesFolder(): Folder
	return getOrCreate(ReplicatedStorage, REMOTES_FOLDER_NAME, "Folder")
end

export type PromiseLike<T> = {
	andThen: (self: PromiseLike<T>, onResolve: (T) -> ()) -> PromiseLike<T>,
	catch: (self: PromiseLike<T>, onReject: (string) -> ()) -> PromiseLike<T>,
	await: (self: PromiseLike<T>) -> (boolean, T | string),
}

local function runAsync<T>(fn: () -> T): PromiseLike<T>
	local resolved = false
	local ok = false
	local result: any = nil
	local resolveCallbacks: { (T) -> () } = {}
	local rejectCallbacks: { (string) -> () } = {}
	local waiters: { thread } = {}

	task.spawn(function()
		local success, value = pcall(fn)
		resolved = true
		ok = success
		result = if success then value else tostring(value)

		local callbacks: { (any) -> () } = if success then resolveCallbacks else rejectCallbacks
		for _, cb in callbacks do
			task.spawn(cb, result)
		end
		for _, thread in waiters do
			task.spawn(thread, ok, result)
		end
		table.clear(waiters)
	end)

	local promise: any = {}

	local function attach(expectOk: boolean, list: { (any) -> () }, cb: (any) -> ())
		if resolved then
			if ok == expectOk then
				task.spawn(cb, result)
			end
		else
			table.insert(list, cb)
		end
		return promise
	end

	function promise:andThen(cb: (T) -> ())
		return attach(true, resolveCallbacks, cb)
	end

	function promise:catch(cb: (string) -> ())
		return attach(false, rejectCallbacks, cb)
	end

	function promise:await(): (boolean, any)
		if resolved then
			return ok, result
		end
		table.insert(waiters, coroutine.running())
		return coroutine.yield()
	end

	return promise :: PromiseLike<T>
end

local Net = {}

export type FnOptions = {
	name: string?,
	validate: ((...any) -> boolean)?,
}

function Net.fn(optsOrName: (FnOptions | string)?): any
	local opts: FnOptions = if typeof(optsOrName) == "string"
		then { name = optsOrName }
		elseif optsOrName then optsOrName
		else {}

	local remoteName = opts.name
	local validate = opts.validate
	local remote: RemoteFunction? = nil

	local function ensureRemote(): RemoteFunction
		if not remote then
			assert(remoteName, "Net.fn requires a name or must be passed to Net.define(namespace, defs)")
			remote = getOrCreate(getRemotesFolder(), remoteName, "RemoteFunction")
		end
		return remote :: RemoteFunction
	end

	local obj = { _kind = "fn" }

	function obj:_setName(name: string)
		if not remoteName then
			remoteName = name
		end
	end

	function obj:handle(handler: (Player, ...any) -> ...any)
		assert(IS_SERVER, "Net.fn:handle() can only be called on the server")
		local rf = ensureRemote()
		rf.OnServerInvoke = function(player: Player, ...: any)
			if validate and not validate(...) then
				error(`Invalid arguments for Net.fn '{remoteName}'`)
			end
			return handler(player, ...)
		end
	end

	function obj:call(...: any): PromiseLike<any>
		assert(not IS_SERVER, "Net.fn:call() can only be called on the client")
		local args = table.pack(...)
		return runAsync(function()
			local rf = ensureRemote()
			return rf:InvokeServer(table.unpack(args, 1, args.n))
		end)
	end

	return obj
end

function Net.event(name: string?): any
	local remoteName = name
	local remote: RemoteEvent? = nil

	local function ensureRemote(): RemoteEvent
		if not remote then
			assert(remoteName, "Net.event requires a name or must be passed to Net.define(namespace, defs)")
			remote = getOrCreate(getRemotesFolder(), remoteName, "RemoteEvent")
		end
		return remote :: RemoteEvent
	end

	local obj = { _kind = "event" }

	function obj:_setName(assignedName: string)
		if not remoteName then
			remoteName = assignedName
		end
	end

	function obj:fire(player: Player, ...: any)
		assert(IS_SERVER, "Net.event:fire() can only be called on the server")
		ensureRemote():FireClient(player, ...)
	end

	function obj:fireAll(...: any)
		assert(IS_SERVER, "Net.event:fireAll() can only be called on the server")
		ensureRemote():FireAllClients(...)
	end

	function obj:connect(callback: (...any) -> ()): RBXScriptConnection
		assert(not IS_SERVER, "Net.event:connect() can only be called on the client")
		return ensureRemote().OnClientEvent:Connect(callback)
	end

	return obj
end

function Net.define<T>(namespace: string, definitions: T & { [string]: any }): T
	for key, def in pairs(definitions :: any) do
		if typeof(def) == "table" and def._setName then
			def:_setName(`{namespace}_{key}`)
		end
	end
	return definitions
end

return Net
