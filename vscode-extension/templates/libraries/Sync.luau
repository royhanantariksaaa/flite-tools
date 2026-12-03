--!strict
local Players = game:GetService("Players")
local RunService = game:GetService("RunService")

local Net = require(script.Parent.Net)
local UI = require(script.Parent.UI)

local IS_SERVER = RunService:IsServer()

local Sync = {}

export type PlayerStore<T> = {
	get: (self: PlayerStore<T>, player: Player?) -> T,
	set: (self: PlayerStore<T>, player: Player, value: T) -> (),
	update: (self: PlayerStore<T>, player: Player, fn: (T) -> T) -> (),
	onChange: (self: PlayerStore<T>, callback: (T) -> ()) -> () -> (),
	use: (self: PlayerStore<T>, scope: UI.Scope) -> UI.State<T>,
}

function Sync.playerStore<T>(name: string, defaultValue: T): PlayerStore<T>
	local remotes = Net.define(`Sync_{name}`, {
		update = Net.event(),
		hydrate = Net.fn(),
	})

	local store = {} :: any

	if IS_SERVER then
		local values: { [Player]: T } = {}

		remotes.hydrate:handle(function(player: Player): T
			if values[player] == nil then
				values[player] = defaultValue
			end
			return values[player]
		end)

		Players.PlayerRemoving:Connect(function(player: Player)
			values[player] = nil
		end)

		function store:get(player: Player?): T
			assert(player, "Sync.playerStore:get(player) requires a Player on the server")
			local current = values[player]
			return if current == nil then defaultValue else current
		end

		function store:set(player: Player, value: T)
			if values[player] == value then
				return
			end
			values[player] = value
			remotes.update:fire(player, value)
		end

		function store:update(player: Player, fn: (T) -> T)
			store:set(player, fn(store:get(player)))
		end
	else
		local currentValue: T = defaultValue
		local listeners: { (T) -> () } = {}
		local hydrated = false

		local function notify(newValue: T)
			currentValue = newValue
			for _, cb in listeners do
				task.spawn(cb, newValue)
			end
		end

		remotes.update:connect(function(newValue: T)
			hydrated = true
			notify(newValue)
		end)

		remotes.hydrate:call():andThen(function(initial: T)
			if not hydrated then
				hydrated = true
				notify(initial)
			end
		end)

		function store:get(): T
			return currentValue
		end

		function store:onChange(callback: (T) -> ()): () -> ()
			table.insert(listeners, callback)
			return function()
				local idx = table.find(listeners, callback)
				if idx then
					table.remove(listeners, idx)
				end
			end
		end

		function store:use(scope: UI.Scope): UI.State<T>
			local state, setState = scope.signal(currentValue)
			scope.onCleanup(store:onChange(setState))
			return state
		end
	end

	return store :: PlayerStore<T>
end

return Sync
