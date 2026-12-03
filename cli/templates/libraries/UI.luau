--!native
--!optimize 2
--!strict
--[=[
	UI.luau — Standalone Shape A Reactive UI Library (SolidJS + Flexbox Props)
	Zero external dependencies. Covers Roblox's full UI instance surface:
	- Containers & Layouts: Box (Frame), Column, Row, Grid, Table, Pages, Canvas (CanvasGroup), Scroll (ScrollingFrame)
	- Content & Interactive: Text (TextLabel), Button (TextButton / ImageButton), Image (ImageLabel),
	  Input (TextBox), Viewport (ViewportFrame), Video (VideoFrame), Path (Path2D)
	- Layer Collectors: Screen (ScreenGui), Billboard (BillboardGui), Surface (SurfaceGui)
	- Modifiers & Constraints (inline on props AND standalone constructors):
	  Corner, Stroke, Padding, Gradient, Scale, AspectRatio, SizeConstraint, TextSizeConstraint,
	  FlexItem, DragDetector, ListLayout, GridLayout, TableLayout, PageLayout
	- Control Flow & State: scope.signal, scope.computed, scope.effect, UI.Show, UI.For, UI.mount
]=]

-- ━━ 1. Embedded Reactive Kernel ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export type State<T> = typeof(setmetatable(
	{} :: {
		_isState: boolean,
		get: (self: any) -> T,
		peek: (self: any) -> T,
		map: <U>(self: any, fn: (T) -> U) -> State<U>,
	},
	{} :: { __call: (self: any) -> T }
))

export type Setter<T> = (nextValue: T | ((prev: T) -> T)) -> ()

export type Scope = {
	signal: <T>(initial: T) -> (State<T>, Setter<T>),
	computed: <T>(fn: () -> T) -> State<T>,
	effect: (fn: () -> ()) -> (),
	onCleanup: (fn: () -> ()) -> (),
	destroy: (self: Scope) -> (),
}

type Binding = { inst: any, prop: string }

local activeScope: any = nil
local activeComputed: any = nil
local activeThemeRules: { [string]: { [string]: any } }? = nil
local themeRuleMap: { [any]: { [string]: { [string]: any } } } = setmetatable({}, { __mode = "k" }) :: any

local function createStateNode<T>(initial: T, owner: any): (State<T>, (T) -> ())
	local current: T = initial
	local bindings: { Binding }? = nil
	local dependents: { () -> () }? = nil
	local alive = true

	local stateObj: any = { _isState = true }

	local function read(): T
		if activeComputed and alive then
			if not dependents then
				dependents = { activeComputed }
			elseif not table.find(dependents, activeComputed) then
				table.insert(dependents, activeComputed)
			end
		end
		return current
	end

	local function peek(): T
		return current
	end

	local function write(nextVal: any)
		if not alive then
			return
		end
		local resolved: T = if type(nextVal) == "function" then nextVal(current) else nextVal
		if resolved == current then
			return
		end
		current = resolved

		if bindings then
			for i = 1, #bindings do
				local b = bindings[i]
				b.inst[b.prop] = resolved
			end
		end

		if dependents then
			for i = 1, #dependents do
				dependents[i]()
			end
		end
	end

	function stateObj._bind(inst: Instance, prop: string)
		if not bindings then
			bindings = { { inst = inst :: any, prop = prop } }
		else
			table.insert(bindings, { inst = inst :: any, prop = prop })
		end
		local anyInst: any = inst
		anyInst[prop] = current
	end

	function stateObj._dispose()
		alive = false
		bindings = nil
		dependents = nil
	end

	stateObj.get = read
	stateObj.peek = peek
	stateObj.set = write

	local function mapState<U>(self: State<T>, fn: (T) -> U): State<U>
		local mapped, setMapped = createStateNode(fn(current), owner)
		local function recompute()
			setMapped(fn(current))
		end
		if not dependents then
			dependents = { recompute }
		else
			table.insert(dependents, recompute)
		end
		return mapped
	end

	stateObj.map = mapState

	setmetatable(stateObj, {
		__call = function(): T
			return read()
		end,
	})

	if owner then
		table.insert(owner._disposables, stateObj._dispose)
	end

	return stateObj :: any, write
end

local function createScope(): Scope
	local disposables: { () -> () } = {}
	local cleanups: { () -> () } = {}
	local destroyed = false

	local scope: any = {
		_disposables = disposables,
	}

	function scope.signal<T>(initial: T): (State<T>, Setter<T>)
		return createStateNode(initial, scope)
	end

	function scope.computed<T>(fn: () -> T): State<T>
		local prev = activeComputed
		local setVal: (T) -> ()
		local state: State<T>

		local function recompute()
			local outer = activeComputed
			activeComputed = recompute
			local nextVal = fn()
			activeComputed = outer
			if setVal then
				setVal(nextVal)
			end
			return nextVal
		end

		activeComputed = recompute
		local initial = fn()
		activeComputed = prev

		state, setVal = createStateNode(initial, scope)
		return state
	end

	function scope.effect(fn: () -> ())
		local function run()
			local outer = activeComputed
			activeComputed = run
			fn()
			activeComputed = outer
		end
		run()
	end

	function scope.onCleanup(fn: () -> ())
		if not destroyed then
			table.insert(cleanups, fn)
		end
	end

	function scope.destroy()
		if destroyed then
			return
		end
		destroyed = true
		for i = #cleanups, 1, -1 do
			cleanups[i]()
		end
		for i = #disposables, 1, -1 do
			disposables[i]()
		end
		table.clear(cleanups)
		table.clear(disposables)
	end

	return scope :: Scope
end

-- ━━ 2. Strictly-Typed Props & Modifier Specs ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export type Prop<T> = T | State<T>
export type Element = Instance
export type Children = { Element }?

export type StrokeSpec = {
	color: Prop<Color3>?,
	thickness: Prop<number>?,
	transparency: Prop<number>?,
	mode: Enum.ApplyStrokeMode?,
	lineJoinMode: Enum.LineJoinMode?,
	borderStrokePosition: Enum.BorderStrokePosition?,
	borderOffset: Prop<UDim>?,
	enabled: Prop<boolean>?,
}

export type ShadowSpec = {
	color: Prop<Color3>?,
	transparency: Prop<number>?,
	blurRadius: Prop<number>?,
	spread: Prop<number>?,
	offset: Prop<Vector2>?,
	inset: Prop<boolean>?,
	showBehindParent: Prop<boolean>?,
	mode: any?, -- Enum.UIShadowMode
	zIndex: Prop<number>?,
	enabled: Prop<boolean>?,
	gradient: GradientSpec?,
}

export type StyleSheetProps = {
	name: string?,
	tokens: { [string]: any }?,
	derives: { StyleSheet }?,
}

export type StyleRuleProps = {
	name: string?,
	selector: string,
	priority: number?,
	properties: { [string]: any }?,
}

export type StyleDeriveProps = {
	styleSheet: Prop<StyleSheet?>,
	priority: number?,
}

export type StyleQueryProps = {
	name: string?,
	conditions: { [string]: any }?,
}

export type CssSpec = {
	name: string?,
	tokens: { [string]: any }?,
	derives: { StyleSheet }?,
	rules: { [string]: { [string]: any } }?,
}

export type MountOptions = {
	name: string?,
	theme: StyleSheet?,
}

export type PaddingSpec = number | {
	top: number?,
	bottom: number?,
	left: number?,
	right: number?,
	x: number?,
	y: number?,
}

export type GradientSpec = {
	color: Prop<ColorSequence>?,
	transparency: Prop<NumberSequence>?,
	rotation: Prop<number>?,
	offset: Prop<Vector2>?,
	enabled: Prop<boolean>?,
}

export type AspectRatioSpec = number | {
	ratio: Prop<number>,
	type: Enum.AspectType?,
	axis: Enum.DominantAxis?,
}

export type SizeConstraintSpec = {
	min: Prop<Vector2>?,
	max: Prop<Vector2>?,
}

export type TextSizeConstraintSpec = {
	min: Prop<number>?,
	max: Prop<number>?,
}

export type FlexItemSpec = {
	mode: Enum.UIFlexMode?,
	grow: Prop<number>?,
	shrink: Prop<number>?,
	align: Enum.ItemLineAlignment?,
}

export type DragDetectorSpec = {
	style: Enum.UIDragDetectorDragStyle?,
	responseStyle: Enum.UIDragDetectorResponseStyle?,
	dragAxis: Vector2?,
	boundingUI: GuiBase2d?,
	enabled: Prop<boolean>?,
	onDragStart: ((inputPos: Vector2) -> ())?,
	onDragContinue: ((inputPos: Vector2) -> ())?,
	onDragEnd: ((inputPos: Vector2) -> ())?,
}

export type ParticlesSpec = {
	name: string?,
	texture: Prop<string>?,
	color: Prop<ColorSequence>?,
	transparency: Prop<NumberSequence>?,
	size: Prop<NumberSequence>?,
	speed: Prop<NumberRange>?,
	lifetime: Prop<NumberRange>?,
	rate: Prop<number>?,
	acceleration: Prop<Vector2>?,
	drag: Prop<number>?,
	spreadAngle: Prop<any>?,
	rotation: Prop<NumberRange>?,
	rotSpeed: Prop<NumberRange>?,
	squash: Prop<NumberSequence>?,
	timeScale: Prop<number>?,
	zIndex: Prop<number>?,
	enabled: Prop<boolean>?,
	props: { [string]: any }?,
}

export type BaseProps = {
	name: string?,
	size: Prop<UDim2>?,
	width: number?,
	height: number?,
	fullSize: boolean?,
	autoSize: Enum.AutomaticSize?,
	position: Prop<UDim2>?,
	anchorPoint: Vector2?,
	center: boolean?,
	rotation: Prop<number>?,
	layoutOrder: Prop<number>?,
	zIndex: Prop<number>?,
	visible: Prop<boolean>?,
	active: Prop<boolean>?,
	selectable: Prop<boolean>?,
	clipsDescendants: boolean?,
	bg: Prop<Color3>?,
	bgTransparency: Prop<number>?,
	-- Inline UI Modifiers & Constraints
	corner: (number | UDim)?,
	stroke: StrokeSpec?,
	shadow: ShadowSpec?,
	padding: PaddingSpec?,
	gradient: GradientSpec?,
	scale: Prop<number>?,
	aspectRatio: AspectRatioSpec?,
	sizeConstraint: SizeConstraintSpec?,
	flexItem: FlexItemSpec?,
	dragDetector: DragDetectorSpec?,
	particles: ParticlesSpec?,
	-- Native Roblox UI Styling
	class: string?,
	tags: { string }?,
	styleSheet: StyleSheet?,
	-- Escape hatch for any raw Roblox property
	props: { [string]: any }?,
}

export type Align = "start" | "center" | "end"
export type Justify = "start" | "center" | "end" | "spaceBetween" | "spaceAround" | "spaceEvenly"
export type TextAlignX = "left" | "center" | "right"
export type TextAlignY = "top" | "center" | "bottom"
export type ScrollDirection = "vertical" | "horizontal"

export type FlexProps = {
	name: string?,
	size: Prop<UDim2>?,
	width: number?,
	height: number?,
	fullSize: boolean?,
	autoSize: Enum.AutomaticSize?,
	position: Prop<UDim2>?,
	anchorPoint: Vector2?,
	center: boolean?,
	rotation: Prop<number>?,
	layoutOrder: Prop<number>?,
	zIndex: Prop<number>?,
	visible: Prop<boolean>?,
	active: Prop<boolean>?,
	selectable: Prop<boolean>?,
	clipsDescendants: boolean?,
	bg: Prop<Color3>?,
	bgTransparency: Prop<number>?,
	corner: (number | UDim)?,
	stroke: StrokeSpec?,
	shadow: ShadowSpec?,
	padding: PaddingSpec?,
	gradient: GradientSpec?,
	scale: Prop<number>?,
	aspectRatio: AspectRatioSpec?,
	sizeConstraint: SizeConstraintSpec?,
	flexItem: FlexItemSpec?,
	dragDetector: DragDetectorSpec?,
	particles: ParticlesSpec?,
	class: string?,
	tags: { string }?,
	styleSheet: StyleSheet?,
	props: { [string]: any }?,
	gap: number?,
	align: Align?,
	justify: Justify?,
	wrap: boolean?,
}

export type GridProps = {
	name: string?,
	size: Prop<UDim2>?,
	width: number?,
	height: number?,
	fullSize: boolean?,
	autoSize: Enum.AutomaticSize?,
	position: Prop<UDim2>?,
	anchorPoint: Vector2?,
	center: boolean?,
	rotation: Prop<number>?,
	layoutOrder: Prop<number>?,
	zIndex: Prop<number>?,
	visible: Prop<boolean>?,
	active: Prop<boolean>?,
	selectable: Prop<boolean>?,
	clipsDescendants: boolean?,
	bg: Prop<Color3>?,
	bgTransparency: Prop<number>?,
	corner: (number | UDim)?,
	stroke: StrokeSpec?,
	shadow: ShadowSpec?,
	padding: PaddingSpec?,
	gradient: GradientSpec?,
	scale: Prop<number>?,
	aspectRatio: AspectRatioSpec?,
	sizeConstraint: SizeConstraintSpec?,
	flexItem: FlexItemSpec?,
	dragDetector: DragDetectorSpec?,
	particles: ParticlesSpec?,
	class: string?,
	tags: { string }?,
	styleSheet: StyleSheet?,
	props: { [string]: any }?,
	cellSize: Prop<UDim2>?,
	cellPadding: Prop<UDim2>?,
	gap: number?,
	fillDirection: Enum.FillDirection?,
	maxCells: number?,
	align: Align?,
	alignY: Align?,
}

export type TableProps = BaseProps & {
	padding: Prop<UDim2>?,
	fillEmptySpaceColumns: boolean?,
	fillEmptySpaceRows: boolean?,
	majorAxis: Enum.TableMajorAxis?,
}

export type PagesProps = BaseProps & {
	animated: boolean?,
	circular: boolean?,
	easingDirection: Enum.EasingDirection?,
	easingStyle: Enum.EasingStyle?,
	tweenTime: number?,
	gap: number?,
	fillDirection: Enum.FillDirection?,
	gamepadInputEnabled: boolean?,
	scrollWheelInputEnabled: boolean?,
	touchInputEnabled: boolean?,
}

export type CanvasProps = BaseProps & {
	groupColor: Prop<Color3>?,
	groupTransparency: Prop<number>?,
}

export type ScrollProps = {
	name: string?,
	size: Prop<UDim2>?,
	width: number?,
	height: number?,
	fullSize: boolean?,
	autoSize: Enum.AutomaticSize?,
	position: Prop<UDim2>?,
	anchorPoint: Vector2?,
	center: boolean?,
	rotation: Prop<number>?,
	layoutOrder: Prop<number>?,
	zIndex: Prop<number>?,
	visible: Prop<boolean>?,
	active: Prop<boolean>?,
	selectable: Prop<boolean>?,
	clipsDescendants: boolean?,
	bg: Prop<Color3>?,
	bgTransparency: Prop<number>?,
	corner: (number | UDim)?,
	stroke: StrokeSpec?,
	shadow: ShadowSpec?,
	padding: PaddingSpec?,
	gradient: GradientSpec?,
	scale: Prop<number>?,
	aspectRatio: AspectRatioSpec?,
	sizeConstraint: SizeConstraintSpec?,
	flexItem: FlexItemSpec?,
	dragDetector: DragDetectorSpec?,
	particles: ParticlesSpec?,
	class: string?,
	tags: { string }?,
	styleSheet: StyleSheet?,
	props: { [string]: any }?,
	canvasSize: Prop<UDim2>?,
	autoCanvasSize: Enum.AutomaticSize?,
	canvasPosition: Prop<Vector2>?,
	scrollDirection: Enum.ScrollingDirection?,
	scrollBarThickness: Prop<number>?,
	scrollBarColor: Prop<Color3>?,
	scrollBarTransparency: Prop<number>?,
	elasticBehavior: Enum.ElasticBehavior?,
	scrollingEnabled: Prop<boolean>?,
	direction: ScrollDirection?,
	gap: number?,
	align: Align?,
}

export type TextProps = {
	name: string?,
	size: Prop<UDim2>?,
	width: number?,
	height: number?,
	fullSize: boolean?,
	autoSize: Enum.AutomaticSize?,
	position: Prop<UDim2>?,
	anchorPoint: Vector2?,
	center: boolean?,
	rotation: Prop<number>?,
	layoutOrder: Prop<number>?,
	zIndex: Prop<number>?,
	visible: Prop<boolean>?,
	active: Prop<boolean>?,
	selectable: Prop<boolean>?,
	clipsDescendants: boolean?,
	bg: Prop<Color3>?,
	bgTransparency: Prop<number>?,
	corner: (number | UDim)?,
	stroke: StrokeSpec?,
	shadow: ShadowSpec?,
	padding: PaddingSpec?,
	gradient: GradientSpec?,
	scale: Prop<number>?,
	aspectRatio: AspectRatioSpec?,
	sizeConstraint: SizeConstraintSpec?,
	flexItem: FlexItemSpec?,
	dragDetector: DragDetectorSpec?,
	particles: ParticlesSpec?,
	class: string?,
	tags: { string }?,
	styleSheet: StyleSheet?,
	props: { [string]: any }?,
	text: Prop<string>,
	textSize: Prop<number>?,
	textScaled: boolean?,
	color: Prop<Color3>?,
	textTransparency: Prop<number>?,
	font: Enum.Font?,
	fontFace: Font?,
	bold: boolean?,
	alignX: TextAlignX?,
	alignY: TextAlignY?,
	wrapped: boolean?,
	richText: boolean?,
	truncate: Enum.TextTruncate?,
	lineHeight: Prop<number>?,
	textStroke: StrokeSpec?,
	textSizeConstraint: TextSizeConstraintSpec?,
}

export type ImageProps = BaseProps & {
	image: Prop<string>,
	imageColor: Prop<Color3>?,
	imageTransparency: Prop<number>?,
	scaleType: Enum.ScaleType?,
	sliceCenter: Rect?,
	sliceScale: Prop<number>?,
	tileSize: UDim2?,
	rectOffset: Prop<Vector2>?,
	rectSize: Prop<Vector2>?,
	resampleMode: Enum.ResamplerMode?,
}

export type ButtonProps = BaseProps & {
	text: Prop<string>?,
	textSize: Prop<number>?,
	textScaled: boolean?,
	color: Prop<Color3>?,
	font: Enum.Font?,
	fontFace: Font?,
	bold: boolean?,
	textStroke: StrokeSpec?,
	textSizeConstraint: TextSizeConstraintSpec?,
	image: Prop<string>?,
	hoverImage: Prop<string>?,
	pressedImage: Prop<string>?,
	imageColor: Prop<Color3>?,
	imageTransparency: Prop<number>?,
	scaleType: Enum.ScaleType?,
	sliceCenter: Rect?,
	sliceScale: Prop<number>?,
	rectOffset: Prop<Vector2>?,
	rectSize: Prop<Vector2>?,
	resampleMode: Enum.ResamplerMode?,
	autoButtonColor: boolean?,
	modal: boolean?,
	onClick: (() -> ())?,
	onRightClick: (() -> ())?,
	onHover: ((hovering: boolean) -> ())?,
	onPress: ((pressing: boolean) -> ())?,
}

export type InputProps = {
	name: string?,
	size: Prop<UDim2>?,
	width: number?,
	height: number?,
	fullSize: boolean?,
	autoSize: Enum.AutomaticSize?,
	position: Prop<UDim2>?,
	anchorPoint: Vector2?,
	center: boolean?,
	rotation: Prop<number>?,
	layoutOrder: Prop<number>?,
	zIndex: Prop<number>?,
	visible: Prop<boolean>?,
	active: Prop<boolean>?,
	selectable: Prop<boolean>?,
	clipsDescendants: boolean?,
	bg: Prop<Color3>?,
	bgTransparency: Prop<number>?,
	corner: (number | UDim)?,
	stroke: StrokeSpec?,
	shadow: ShadowSpec?,
	padding: PaddingSpec?,
	gradient: GradientSpec?,
	scale: Prop<number>?,
	aspectRatio: AspectRatioSpec?,
	sizeConstraint: SizeConstraintSpec?,
	flexItem: FlexItemSpec?,
	dragDetector: DragDetectorSpec?,
	particles: ParticlesSpec?,
	class: string?,
	tags: { string }?,
	styleSheet: StyleSheet?,
	props: { [string]: any }?,
	text: Prop<string>?,
	placeholder: Prop<string>?,
	placeholderColor: Color3?,
	textSize: Prop<number>?,
	textScaled: boolean?,
	color: Prop<Color3>?,
	font: Enum.Font?,
	fontFace: Font?,
	alignX: TextAlignX?,
	alignY: TextAlignY?,
	wrapped: boolean?,
	multiLine: boolean?,
	textEditable: Prop<boolean>?,
	clearOnFocus: boolean?,
	textSizeConstraint: TextSizeConstraintSpec?,
	bindText: any?,
	onTextChange: ((text: string) -> ())?,
	onFocused: (() -> ())?,
	onFocusLost: ((enterPressed: boolean, text: string) -> ())?,
}

export type ViewportProps = BaseProps & {
	ambient: Prop<Color3>?,
	lightColor: Prop<Color3>?,
	lightDirection: Prop<Vector3>?,
	currentCamera: Prop<Camera?>?,
	imageColor: Prop<Color3>?,
	imageTransparency: Prop<number>?,
}

export type VideoProps = BaseProps & {
	video: Prop<string>,
	playing: Prop<boolean>?,
	looped: Prop<boolean>?,
	volume: Prop<number>?,
	timePosition: Prop<number>?,
	onEnded: (() -> ())?,
}

export type PathProps = {
	name: string?,
	points: Prop<{ Path2DControlPoint }>?,
	color: Prop<Color3>?,
	thickness: Prop<number>?,
	transparency: Prop<number>?,
	closed: Prop<boolean>?,
	visible: Prop<boolean>?,
	zIndex: Prop<number>?,
	props: { [string]: any }?,
}

export type ScreenProps = {
	name: string?,
	displayOrder: Prop<number>?,
	enabled: Prop<boolean>?,
	ignoreGuiInset: boolean?,
	resetOnSpawn: boolean?,
	zIndexBehavior: Enum.ZIndexBehavior?,
	screenInsets: Enum.ScreenInsets?,
	safeAreaCompatibility: Enum.SafeAreaCompatibility?,
	styleSheet: StyleSheet?,
	props: { [string]: any }?,
}

export type BillboardProps = {
	name: string?,
	adornee: Prop<Instance?>?,
	size: Prop<UDim2>?,
	studsOffset: Prop<Vector3>?,
	studsOffsetWorldSpace: Prop<Vector3>?,
	extentsOffset: Prop<Vector3>?,
	maxDistance: Prop<number>?,
	alwaysOnTop: Prop<boolean>?,
	active: Prop<boolean>?,
	enabled: Prop<boolean>?,
	clipsDescendants: boolean?,
	lightInfluence: Prop<number>?,
	resetOnSpawn: boolean?,
	zIndexBehavior: Enum.ZIndexBehavior?,
	props: { [string]: any }?,
}

export type SurfaceProps = {
	name: string?,
	adornee: Prop<Instance?>?,
	face: Enum.NormalId?,
	canvasSize: Prop<Vector2>?,
	pixelsPerStud: Prop<number>?,
	sizingMode: Enum.SurfaceGuiSizingMode?,
	alwaysOnTop: Prop<boolean>?,
	active: Prop<boolean>?,
	enabled: Prop<boolean>?,
	clipsDescendants: boolean?,
	lightInfluence: Prop<number>?,
	maxDistance: Prop<number>?,
	zOffset: Prop<number>?,
	resetOnSpawn: boolean?,
	zIndexBehavior: Enum.ZIndexBehavior?,
	props: { [string]: any }?,
}

-- ━━ 3. Lookup Tables & Binding Helpers ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

local ALIGN_H: { [string]: Enum.HorizontalAlignment } = {
	start = Enum.HorizontalAlignment.Left,
	left = Enum.HorizontalAlignment.Left,
	center = Enum.HorizontalAlignment.Center,
	["end"] = Enum.HorizontalAlignment.Right,
	right = Enum.HorizontalAlignment.Right,
}

local ALIGN_V: { [string]: Enum.VerticalAlignment } = {
	start = Enum.VerticalAlignment.Top,
	top = Enum.VerticalAlignment.Top,
	center = Enum.VerticalAlignment.Center,
	["end"] = Enum.VerticalAlignment.Bottom,
	bottom = Enum.VerticalAlignment.Bottom,
}

local TEXT_X: { [string]: Enum.TextXAlignment } = {
	left = Enum.TextXAlignment.Left,
	center = Enum.TextXAlignment.Center,
	right = Enum.TextXAlignment.Right,
}

local TEXT_Y: { [string]: Enum.TextYAlignment } = {
	top = Enum.TextYAlignment.Top,
	center = Enum.TextYAlignment.Center,
	bottom = Enum.TextYAlignment.Bottom,
}

local FLEX_JUSTIFY: { [string]: Enum.UIFlexAlignment } = {
	spaceBetween = Enum.UIFlexAlignment.SpaceBetween,
	spaceAround = Enum.UIFlexAlignment.SpaceAround,
	spaceEvenly = Enum.UIFlexAlignment.SpaceEvenly,
}

local function bindProp(instance: Instance, prop: string, value: any)
	if value == nil then
		return
	end
	if type(value) == "table" then
		if value._isState and value._bind then
			value._bind(instance, prop)
			return
		elseif type(value.Get) == "function" then
			local anyInst: any = instance
			anyInst[prop] = value:Get()
			return
		end
	end
	local anyInst: any = instance
	anyInst[prop] = value
end

-- ━━ 4. Modifier & Constraint Constructors ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

local UI = {}

function UI.Corner(radius: number | UDim): UICorner
	local c = Instance.new("UICorner")
	c.CornerRadius = if type(radius) == "number" then UDim.new(0, radius) else radius
	return c
end

function UI.Stroke(spec: StrokeSpec, defaultMode: Enum.ApplyStrokeMode?): UIStroke
	local s = Instance.new("UIStroke")
	s.ApplyStrokeMode = spec.mode or defaultMode or Enum.ApplyStrokeMode.Border
	bindProp(s, "Color", spec.color or Color3.fromRGB(255, 255, 255))
	bindProp(s, "Thickness", spec.thickness or 1)
	if spec.transparency ~= nil then
		bindProp(s, "Transparency", spec.transparency)
	end
	if spec.lineJoinMode then
		s.LineJoinMode = spec.lineJoinMode
	end
	if spec.borderStrokePosition then
		(s :: any).BorderStrokePosition = spec.borderStrokePosition
	end
	if spec.borderOffset ~= nil then
		bindProp(s, "BorderOffset", spec.borderOffset)
	end
	if spec.enabled ~= nil then
		bindProp(s, "Enabled", spec.enabled)
	end
	return s
end

function UI.Shadow(spec: ShadowSpec): Element
	local sh: any = Instance.new("UIShadow" :: any)
	if spec.color ~= nil then
		bindProp(sh, "Color", spec.color)
	end
	if spec.transparency ~= nil then
		bindProp(sh, "Transparency", spec.transparency)
	end
	if spec.blurRadius ~= nil then
		bindProp(sh, "BlurRadius", spec.blurRadius)
	end
	if spec.spread ~= nil then
		bindProp(sh, "Spread", spec.spread)
	end
	if spec.offset ~= nil then
		bindProp(sh, "Offset", spec.offset)
	end
	if spec.inset ~= nil then
		bindProp(sh, "Inset", spec.inset)
	end
	if spec.showBehindParent ~= nil then
		bindProp(sh, "ShowBehindParent", spec.showBehindParent)
	end
	if spec.mode ~= nil then
		sh.Mode = spec.mode
	end
	if spec.zIndex ~= nil then
		bindProp(sh, "ZIndex", spec.zIndex)
	end
	if spec.enabled ~= nil then
		bindProp(sh, "Enabled", spec.enabled)
	end
	if spec.gradient then
		UI.Gradient(spec.gradient).Parent = sh
	end
	return sh
end

function UI.StyleLink(styleSheet: Prop<StyleSheet?>): Element
	local link: any = Instance.new("StyleLink" :: any)
	bindProp(link, "StyleSheet", styleSheet)
	return link
end

function UI.StyleDerive(props: StyleDeriveProps): Element
	local derive: any = Instance.new("StyleDerive" :: any)
	bindProp(derive, "StyleSheet", props.styleSheet)
	if props.priority ~= nil then
		derive.Priority = props.priority
	end
	return derive
end

function UI.StyleRule(props: StyleRuleProps, children: Children): Element
	local rule: any = Instance.new("StyleRule" :: any)
	if props.name then
		rule.Name = props.name
	end
	rule.Selector = props.selector
	if props.priority ~= nil then
		rule.Priority = props.priority
	end
	if props.properties then
		rule:SetProperties(props.properties)
	end
	if children then
		for i = 1, #children do
			children[i].Parent = rule
		end
	end
	return rule
end

function UI.StyleQuery(props: StyleQueryProps, children: Children): Element
	local query: any = Instance.new("StyleQuery" :: any)
	if props.name then
		query.Name = props.name
	end
	if props.conditions and type(query.SetConditions) == "function" then
		query:SetConditions(props.conditions)
	end
	if children then
		for i = 1, #children do
			children[i].Parent = query
		end
	end
	return query
end

function UI.StyleSheet(props: StyleSheetProps, children: Children): Element
	local sheet: any = Instance.new("StyleSheet" :: any)
	if props.name then
		sheet.Name = props.name
	end
	if props.tokens then
		for k, v in pairs(props.tokens) do
			sheet:SetAttribute(k, v)
		end
	end
	if props.derives then
		for i = 1, #props.derives do
			UI.StyleDerive({ styleSheet = props.derives[i], priority = i }).Parent = sheet
		end
	end
	if children then
		for i = 1, #children do
			children[i].Parent = sheet
		end
	end
	return sheet
end

function UI.css(spec: CssSpec): StyleSheet
	local tokens = spec.tokens
	local rules: { Element } = {}
	local classMap: { [string]: { [string]: any } } = {}
	if spec.rules then
		for selector, rawProps in pairs(spec.rules) do
			local resolved: { [string]: any } = {}
			for k, v in pairs(rawProps) do
				if tokens and type(v) == "string" and string.sub(v, 1, 1) == "$" then
					local tokenVal = tokens[string.sub(v, 2)]
					resolved[k] = if tokenVal ~= nil then tokenVal else v
				else
					resolved[k] = v
				end
			end
			if string.sub(selector, 1, 1) == "." and not string.find(selector, "[:%s>]") then
				classMap[string.sub(selector, 2)] = resolved
			end
			table.insert(rules, UI.StyleRule({
				selector = selector,
				properties = resolved,
			}))
		end
	end
	local sheet: any = UI.StyleSheet({
		name = spec.name or "Theme",
		tokens = spec.tokens,
		derives = spec.derives,
	}, rules)
	themeRuleMap[sheet] = classMap
	return sheet
end

function UI.Padding(pad: PaddingSpec): UIPadding
	local p = Instance.new("UIPadding")
	if type(pad) == "number" then
		local u = UDim.new(0, pad)
		p.PaddingTop = u
		p.PaddingBottom = u
		p.PaddingLeft = u
		p.PaddingRight = u
	else
		local px = pad.x or 0
		local py = pad.y or 0
		p.PaddingTop = UDim.new(0, pad.top or py)
		p.PaddingBottom = UDim.new(0, pad.bottom or py)
		p.PaddingLeft = UDim.new(0, pad.left or px)
		p.PaddingRight = UDim.new(0, pad.right or px)
	end
	return p
end

function UI.Gradient(spec: GradientSpec): UIGradient
	local g = Instance.new("UIGradient")
	if spec.color ~= nil then
		bindProp(g, "Color", spec.color)
	end
	if spec.transparency ~= nil then
		bindProp(g, "Transparency", spec.transparency)
	end
	if spec.rotation ~= nil then
		bindProp(g, "Rotation", spec.rotation)
	end
	if spec.offset ~= nil then
		bindProp(g, "Offset", spec.offset)
	end
	if spec.enabled ~= nil then
		bindProp(g, "Enabled", spec.enabled)
	end
	return g
end

function UI.Scale(scale: Prop<number>): UIScale
	local s = Instance.new("UIScale")
	bindProp(s, "Scale", scale)
	return s
end

function UI.AspectRatio(spec: AspectRatioSpec): UIAspectRatioConstraint
	local c = Instance.new("UIAspectRatioConstraint")
	if type(spec) == "number" then
		c.AspectRatio = spec
	else
		bindProp(c, "AspectRatio", spec.ratio)
		if spec.type then
			c.AspectType = spec.type
		end
		if spec.axis then
			c.DominantAxis = spec.axis
		end
	end
	return c
end

function UI.SizeConstraint(spec: SizeConstraintSpec): UISizeConstraint
	local c = Instance.new("UISizeConstraint")
	if spec.min ~= nil then
		bindProp(c, "MinSize", spec.min)
	end
	if spec.max ~= nil then
		bindProp(c, "MaxSize", spec.max)
	end
	return c
end

function UI.TextSizeConstraint(spec: TextSizeConstraintSpec): UITextSizeConstraint
	local c = Instance.new("UITextSizeConstraint")
	if spec.min ~= nil then
		bindProp(c, "MinTextSize", spec.min)
	end
	if spec.max ~= nil then
		bindProp(c, "MaxTextSize", spec.max)
	end
	return c
end

function UI.FlexItem(spec: FlexItemSpec): UIFlexItem
	local f = Instance.new("UIFlexItem")
	if spec.mode then
		f.FlexMode = spec.mode
	end
	if spec.grow ~= nil then
		bindProp(f, "GrowRatio", spec.grow)
	end
	if spec.shrink ~= nil then
		bindProp(f, "ShrinkRatio", spec.shrink)
	end
	if spec.align then
		f.ItemLineAlignment = spec.align
	end
	return f
end

function UI.DragDetector(spec: DragDetectorSpec): UIDragDetector
	local d = Instance.new("UIDragDetector")
	if spec.style then
		d.DragStyle = spec.style
	end
	if spec.responseStyle then
		d.ResponseStyle = spec.responseStyle
	end
	if spec.dragAxis then
		d.DragAxis = spec.dragAxis
	end
	if spec.boundingUI then
		d.BoundingUI = spec.boundingUI
	end
	if spec.enabled ~= nil then
		bindProp(d, "Enabled", spec.enabled)
	end
	if spec.onDragStart then
		d.DragStart:Connect(spec.onDragStart)
	end
	if spec.onDragContinue then
		d.DragContinue:Connect(spec.onDragContinue)
	end
	if spec.onDragEnd then
		d.DragEnd:Connect(spec.onDragEnd)
	end
	return d
end

function UI.Particles(spec: ParticlesSpec): Element
	local ok, emitter = pcall(function()
		return Instance.new("ParticleEmitter2D" :: any)
	end)
	if not ok or not emitter then
		local fallback = Instance.new("Folder")
		fallback.Name = spec.name or "ParticleEmitter2D"
		return fallback
	end
	local pe: any = emitter
	if spec.name then
		pe.Name = spec.name
	end
	if spec.texture ~= nil then
		bindProp(pe, "Texture", spec.texture)
	end
	if spec.color ~= nil then
		bindProp(pe, "Color", spec.color)
	end
	if spec.transparency ~= nil then
		bindProp(pe, "Transparency", spec.transparency)
	end
	if spec.size ~= nil then
		bindProp(pe, "Size", spec.size)
	end
	if spec.speed ~= nil then
		bindProp(pe, "Speed", spec.speed)
	end
	if spec.lifetime ~= nil then
		bindProp(pe, "Lifetime", spec.lifetime)
	end
	if spec.rate ~= nil then
		bindProp(pe, "Rate", spec.rate)
	end
	if spec.acceleration ~= nil then
		bindProp(pe, "Acceleration", spec.acceleration)
	end
	if spec.drag ~= nil then
		bindProp(pe, "Drag", spec.drag)
	end
	if spec.spreadAngle ~= nil then
		bindProp(pe, "SpreadAngle", spec.spreadAngle)
	end
	if spec.rotation ~= nil then
		bindProp(pe, "Rotation", spec.rotation)
	end
	if spec.rotSpeed ~= nil then
		bindProp(pe, "RotSpeed", spec.rotSpeed)
	end
	if spec.squash ~= nil then
		bindProp(pe, "Squash", spec.squash)
	end
	if spec.timeScale ~= nil then
		bindProp(pe, "TimeScale", spec.timeScale)
	end
	if spec.zIndex ~= nil then
		bindProp(pe, "ZIndex", spec.zIndex)
	end
	if spec.enabled ~= nil then
		bindProp(pe, "Enabled", spec.enabled)
	end
	if spec.props then
		for k, v in pairs(spec.props) do
			bindProp(pe, k, v)
		end
	end
	return pe
end

function UI.ListLayout(props: FlexProps, direction: Enum.FillDirection?): UIListLayout
	local dir = direction or Enum.FillDirection.Vertical
	local list = Instance.new("UIListLayout")
	list.FillDirection = dir
	list.SortOrder = Enum.SortOrder.LayoutOrder
	if props.gap then
		list.Padding = UDim.new(0, props.gap)
	end
	if props.wrap then
		list.Wraps = true
	end
	if dir == Enum.FillDirection.Vertical then
		list.HorizontalAlignment = ALIGN_H[props.align or "center"] or Enum.HorizontalAlignment.Center
		if props.justify then
			local flex = FLEX_JUSTIFY[props.justify]
			if flex then
				list.VerticalFlex = flex
			else
				list.VerticalAlignment = ALIGN_V[props.justify] or Enum.VerticalAlignment.Top
			end
		end
	else
		list.VerticalAlignment = ALIGN_V[props.align or "center"] or Enum.VerticalAlignment.Center
		if props.justify then
			local flex = FLEX_JUSTIFY[props.justify]
			if flex then
				list.HorizontalFlex = flex
			else
				list.HorizontalAlignment = ALIGN_H[props.justify] or Enum.HorizontalAlignment.Left
			end
		end
	end
	return list
end

function UI.GridLayout(props: GridProps): UIGridLayout
	local grid = Instance.new("UIGridLayout")
	grid.SortOrder = Enum.SortOrder.LayoutOrder
	if props.cellSize ~= nil then
		bindProp(grid, "CellSize", props.cellSize)
	end
	if props.cellPadding ~= nil then
		bindProp(grid, "CellPadding", props.cellPadding)
	elseif props.gap then
		grid.CellPadding = UDim2.fromOffset(props.gap, props.gap)
	end
	if props.fillDirection then
		grid.FillDirection = props.fillDirection
	end
	if props.maxCells then
		grid.FillDirectionMaxCells = props.maxCells
	end
	if props.align then
		grid.HorizontalAlignment = ALIGN_H[props.align] or Enum.HorizontalAlignment.Left
	end
	if props.alignY then
		grid.VerticalAlignment = ALIGN_V[props.alignY] or Enum.VerticalAlignment.Top
	end
	return grid
end

function UI.TableLayout(props: TableProps): UITableLayout
	local tbl = Instance.new("UITableLayout")
	tbl.SortOrder = Enum.SortOrder.LayoutOrder
	if props.padding ~= nil then
		bindProp(tbl, "Padding", props.padding)
	end
	if props.fillEmptySpaceColumns ~= nil then
		tbl.FillEmptySpaceColumns = props.fillEmptySpaceColumns
	end
	if props.fillEmptySpaceRows ~= nil then
		tbl.FillEmptySpaceRows = props.fillEmptySpaceRows
	end
	if props.majorAxis then
		tbl.MajorAxis = props.majorAxis
	end
	return tbl
end

function UI.PageLayout(props: PagesProps): UIPageLayout
	local pages = Instance.new("UIPageLayout")
	pages.SortOrder = Enum.SortOrder.LayoutOrder
	if props.animated ~= nil then
		pages.Animated = props.animated
	end
	if props.circular ~= nil then
		pages.Circular = props.circular
	end
	if props.easingDirection then
		pages.EasingDirection = props.easingDirection
	end
	if props.easingStyle then
		pages.EasingStyle = props.easingStyle
	end
	if props.tweenTime then
		pages.TweenTime = props.tweenTime
	end
	if props.gap then
		pages.Padding = UDim.new(0, props.gap)
	end
	if props.fillDirection then
		pages.FillDirection = props.fillDirection
	end
	if props.gamepadInputEnabled ~= nil then
		pages.GamepadInputEnabled = props.gamepadInputEnabled
	end
	if props.scrollWheelInputEnabled ~= nil then
		pages.ScrollWheelInputEnabled = props.scrollWheelInputEnabled
	end
	if props.touchInputEnabled ~= nil then
		pages.TouchInputEnabled = props.touchInputEnabled
	end
	return pages
end

-- ━━ 5. Base Application & Child Mounting ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

local function applyBase(inst: GuiObject, p: BaseProps, defaultTransparent: boolean)
	inst.BorderSizePixel = 0
	if p.name then
		inst.Name = p.name
	end

	if p.size ~= nil then
		bindProp(inst, "Size", p.size)
	elseif p.fullSize then
		inst.Size = UDim2.fromScale(1, 1)
	elseif p.width or p.height then
		inst.Size = UDim2.fromOffset(p.width or 0, p.height or 0)
	end

	if p.autoSize then
		inst.AutomaticSize = p.autoSize
	end

	if p.center then
		inst.AnchorPoint = Vector2.new(0.5, 0.5)
		inst.Position = UDim2.fromScale(0.5, 0.5)
	else
		if p.anchorPoint then
			inst.AnchorPoint = p.anchorPoint
		end
		if p.position ~= nil then
			bindProp(inst, "Position", p.position)
		end
	end

	if p.rotation ~= nil then
		bindProp(inst, "Rotation", p.rotation)
	end
	if p.layoutOrder ~= nil then
		bindProp(inst, "LayoutOrder", p.layoutOrder)
	end
	if p.zIndex ~= nil then
		bindProp(inst, "ZIndex", p.zIndex)
	end
	if p.visible ~= nil then
		bindProp(inst, "Visible", p.visible)
	end
	if p.active ~= nil then
		bindProp(inst, "Active", p.active)
	end
	if p.selectable ~= nil then
		bindProp(inst, "Selectable", p.selectable)
	end
	if p.clipsDescendants ~= nil then
		inst.ClipsDescendants = p.clipsDescendants
	end

	if p.bg ~= nil then
		bindProp(inst, "BackgroundColor3", p.bg)
		bindProp(inst, "BackgroundTransparency", if p.bgTransparency ~= nil then p.bgTransparency else 0)
	elseif p.bgTransparency ~= nil then
		bindProp(inst, "BackgroundTransparency", p.bgTransparency)
	elseif defaultTransparent then
		inst.BackgroundTransparency = 1
	end

	-- Optional inline modifiers (zero allocations when omitted)
	if p.corner then
		UI.Corner(p.corner).Parent = inst
	end
	if p.stroke then
		UI.Stroke(p.stroke, Enum.ApplyStrokeMode.Border).Parent = inst
	end
	if p.shadow then
		UI.Shadow(p.shadow).Parent = inst
	end
	if p.padding then
		UI.Padding(p.padding).Parent = inst
	end
	if p.gradient then
		UI.Gradient(p.gradient).Parent = inst
	end
	if p.scale ~= nil then
		UI.Scale(p.scale).Parent = inst
	end
	if p.aspectRatio then
		UI.AspectRatio(p.aspectRatio).Parent = inst
	end
	if p.sizeConstraint then
		UI.SizeConstraint(p.sizeConstraint).Parent = inst
	end
	if p.flexItem then
		UI.FlexItem(p.flexItem).Parent = inst
	end
	if p.dragDetector then
		UI.DragDetector(p.dragDetector).Parent = inst
	end
	if p.particles then
		UI.Particles(p.particles).Parent = inst
	end
	if p.class then
		for token in string.gmatch(p.class, "%S+") do
			inst:AddTag(token)
			if activeThemeRules then
				local ruleProps = activeThemeRules[token]
				if ruleProps then
					for k, v in pairs(ruleProps) do
						bindProp(inst, k, v)
					end
				end
			end
		end
	end
	if p.tags then
		for i = 1, #p.tags do
			inst:AddTag(p.tags[i])
		end
	end
	if p.styleSheet then
		UI.StyleLink(p.styleSheet).Parent = inst
	end

	if p.props then
		for k, v in pairs(p.props) do
			bindProp(inst, k, v)
		end
	end
end

local function mountChildren(parent: Instance, children: Children, assignLayoutOrder: boolean)
	if not children then
		return
	end
	for i = 1, #children do
		local child = children[i]
		if child then
			if assignLayoutOrder and child:IsA("GuiObject") and child.LayoutOrder == 0 then
				child.LayoutOrder = i
			end
			child.Parent = parent
		end
	end
end

-- ━━ 6. Containers & Layout Widgets ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

function UI.Box(props: BaseProps, children: Children): Element
	local frame = Instance.new("Frame")
	applyBase(frame, props, props.bg == nil)
	mountChildren(frame, children, false)
	return frame
end

local function makeFlex(direction: Enum.FillDirection, props: FlexProps, children: Children): Frame
	local frame = Instance.new("Frame")
	if props.size == nil and not props.fullSize and not props.width and not props.height and not props.autoSize then
		frame.AutomaticSize = Enum.AutomaticSize.XY
	end
	applyBase(frame, props, props.bg == nil)
	UI.ListLayout(props, direction).Parent = frame
	mountChildren(frame, children, true)
	return frame
end

function UI.Column(props: FlexProps, children: Children): Element
	return makeFlex(Enum.FillDirection.Vertical, props, children)
end

function UI.Row(props: FlexProps, children: Children): Element
	return makeFlex(Enum.FillDirection.Horizontal, props, children)
end

function UI.Grid(props: GridProps, children: Children): Element
	local frame = Instance.new("Frame")
	applyBase(frame, props, props.bg == nil)
	UI.GridLayout(props).Parent = frame
	mountChildren(frame, children, true)
	return frame
end

function UI.Table(props: TableProps, children: Children): Element
	local frame = Instance.new("Frame")
	applyBase(frame, props, props.bg == nil)
	UI.TableLayout(props).Parent = frame
	mountChildren(frame, children, true)
	return frame
end

function UI.Pages(props: PagesProps, children: Children): Element
	local frame = Instance.new("Frame")
	frame.ClipsDescendants = true
	applyBase(frame, props, props.bg == nil)
	UI.PageLayout(props).Parent = frame
	mountChildren(frame, children, true)
	return frame
end

function UI.Canvas(props: CanvasProps, children: Children): Element
	local group = Instance.new("CanvasGroup")
	applyBase(group, props, props.bg == nil)
	if props.groupColor ~= nil then
		bindProp(group, "GroupColor3", props.groupColor)
	end
	if props.groupTransparency ~= nil then
		bindProp(group, "GroupTransparency", props.groupTransparency)
	end
	mountChildren(group, children, false)
	return group
end

function UI.Scroll(props: ScrollProps, children: Children): Element
	local scroll = Instance.new("ScrollingFrame")
	applyBase(scroll, props, props.bg == nil)

	if props.canvasSize ~= nil then
		bindProp(scroll, "CanvasSize", props.canvasSize)
	else
		scroll.CanvasSize = UDim2.new(0, 0, 0, 0)
	end
	scroll.AutomaticCanvasSize = props.autoCanvasSize or Enum.AutomaticSize.Y

	if props.canvasPosition ~= nil then
		bindProp(scroll, "CanvasPosition", props.canvasPosition)
	end
	if props.scrollDirection then
		scroll.ScrollingDirection = props.scrollDirection
	end
	if props.scrollBarThickness ~= nil then
		bindProp(scroll, "ScrollBarThickness", props.scrollBarThickness)
	end
	if props.scrollBarColor ~= nil then
		bindProp(scroll, "ScrollBarImageColor3", props.scrollBarColor)
	end
	if props.scrollBarTransparency ~= nil then
		bindProp(scroll, "ScrollBarImageTransparency", props.scrollBarTransparency)
	end
	if props.elasticBehavior then
		scroll.ElasticBehavior = props.elasticBehavior
	end
	if props.scrollingEnabled ~= nil then
		bindProp(scroll, "ScrollingEnabled", props.scrollingEnabled)
	end

	local hasList = props.direction ~= nil or props.gap ~= nil
	if hasList then
		local dir = if props.direction == "horizontal" then Enum.FillDirection.Horizontal else Enum.FillDirection.Vertical
		UI.ListLayout({ gap = props.gap, align = props.align }, dir).Parent = scroll
	end

	mountChildren(scroll, children, hasList)
	return scroll
end

-- ━━ 7. Content, Media & Interactive Elements ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

local function applyTextProps(inst: any, props: any, defaultBold: boolean, defaultSize: number, defaultAlignX: Enum.TextXAlignment?)
	if props.fontFace then
		inst.FontFace = props.fontFace
	else
		local isBold = if props.bold ~= nil then props.bold else defaultBold
		inst.Font = props.font or (if isBold then Enum.Font.GothamBold else Enum.Font.GothamMedium)
	end

	if props.text ~= nil then
		bindProp(inst, "Text", props.text)
	else
		inst.Text = ""
	end
	bindProp(inst, "TextSize", props.textSize or defaultSize)
	if props.color ~= nil then
		bindProp(inst, "TextColor3", props.color)
	elseif not props.class and not props.tags then
		inst.TextColor3 = Color3.fromRGB(255, 255, 255)
	end
	if props.textScaled ~= nil then
		inst.TextScaled = props.textScaled
	end
	if props.textTransparency ~= nil then
		bindProp(inst, "TextTransparency", props.textTransparency)
	end
	if props.alignX then
		inst.TextXAlignment = TEXT_X[props.alignX] or defaultAlignX or Enum.TextXAlignment.Center
	end
	if props.alignY then
		inst.TextYAlignment = TEXT_Y[props.alignY] or Enum.TextYAlignment.Center
	end
	if props.wrapped ~= nil then
		inst.TextWrapped = props.wrapped
	end
	if props.richText ~= nil then
		inst.RichText = props.richText
	end
	if props.truncate then
		inst.TextTruncate = props.truncate
	end
	if props.lineHeight ~= nil then
		bindProp(inst, "LineHeight", props.lineHeight)
	end
	if props.textStroke then
		UI.Stroke(props.textStroke, Enum.ApplyStrokeMode.Contextual).Parent = inst
	end
	if props.textSizeConstraint then
		UI.TextSizeConstraint(props.textSizeConstraint).Parent = inst
	end
end

local function applyImageProps(inst: any, props: any)
	bindProp(inst, "Image", props.image)
	if props.imageColor ~= nil then
		bindProp(inst, "ImageColor3", props.imageColor)
	end
	if props.imageTransparency ~= nil then
		bindProp(inst, "ImageTransparency", props.imageTransparency)
	end
	if props.sliceCenter then
		inst.ScaleType = props.scaleType or Enum.ScaleType.Slice
		inst.SliceCenter = props.sliceCenter
		if props.sliceScale ~= nil then
			bindProp(inst, "SliceScale", props.sliceScale)
		end
	elseif props.scaleType then
		inst.ScaleType = props.scaleType
	end
	if props.tileSize then
		inst.TileSize = props.tileSize
	end
	if props.rectOffset ~= nil then
		bindProp(inst, "ImageRectOffset", props.rectOffset)
	end
	if props.rectSize ~= nil then
		bindProp(inst, "ImageRectSize", props.rectSize)
	end
	if props.resampleMode then
		inst.ResampleMode = props.resampleMode
	end
end

function UI.Text(props: TextProps, children: Children): Element
	local label = Instance.new("TextLabel")
	if props.size == nil and not props.fullSize and not props.width and not props.height and not props.autoSize then
		label.AutomaticSize = Enum.AutomaticSize.XY
	end
	applyBase(label, props, true)
	applyTextProps(label, props, false, 18)
	mountChildren(label, children, false)
	return label
end

function UI.Image(props: ImageProps, children: Children): Element
	local img = Instance.new("ImageLabel")
	applyBase(img, props, true)
	applyImageProps(img, props)
	mountChildren(img, children, false)
	return img
end

function UI.Button(props: ButtonProps, children: Children): Element
	local btn: GuiButton
	if props.image ~= nil then
		local ib = Instance.new("ImageButton")
		applyBase(ib, props, props.bg == nil)
		applyImageProps(ib, props)
		if props.hoverImage ~= nil then
			bindProp(ib, "HoverImage", props.hoverImage)
		end
		if props.pressedImage ~= nil then
			bindProp(ib, "PressedImage", props.pressedImage)
		end
		if props.text ~= nil then
			local lbl = Instance.new("TextLabel")
			lbl.Name = "Label"
			lbl.Size = UDim2.fromScale(1, 1)
			lbl.BackgroundTransparency = 1
			applyTextProps(lbl, props, true, 18)
			lbl.Parent = ib
		end
		btn = ib
	else
		local tb = Instance.new("TextButton")
		if props.bg == nil then
			tb.BackgroundColor3 = Color3.fromRGB(59, 130, 246)
		end
		applyBase(tb, props, false)
		applyTextProps(tb, props, true, 18)
		btn = tb
	end

	if props.autoButtonColor ~= nil then
		btn.AutoButtonColor = props.autoButtonColor
	end
	if props.modal ~= nil then
		btn.Modal = props.modal
	end
	if props.onClick then
		btn.Activated:Connect(props.onClick)
	end
	if props.onRightClick then
		btn.MouseButton2Click:Connect(props.onRightClick)
	end
	if props.onHover then
		local cb = props.onHover
		btn.MouseEnter:Connect(function()
			cb(true)
		end)
		btn.MouseLeave:Connect(function()
			cb(false)
		end)
	end
	if props.onPress then
		local cb = props.onPress
		btn.MouseButton1Down:Connect(function()
			cb(true)
		end)
		btn.MouseButton1Up:Connect(function()
			cb(false)
		end)
	end

	mountChildren(btn, children, false)
	return btn
end

function UI.Input(props: InputProps, children: Children): Element
	local box = Instance.new("TextBox")
	if props.bg == nil then
		box.BackgroundColor3 = Color3.fromRGB(36, 40, 52)
	end
	applyBase(box, props, false)
	applyTextProps(box, props, false, 16, Enum.TextXAlignment.Left)
	box.ClearTextOnFocus = if props.clearOnFocus ~= nil then props.clearOnFocus else false
	if props.placeholder ~= nil then
		bindProp(box, "PlaceholderText", props.placeholder)
	end
	if props.placeholderColor then
		box.PlaceholderColor3 = props.placeholderColor
	end
	if props.multiLine ~= nil then
		box.MultiLine = props.multiLine
	end
	if props.textEditable ~= nil then
		bindProp(box, "TextEditable", props.textEditable)
	end

	if props.bindText then
		bindProp(box, "Text", props.bindText)
		box:GetPropertyChangedSignal("Text"):Connect(function()
			if type(props.bindText) == "table" and type(props.bindText.set) == "function" then
				props.bindText.set(box.Text)
			end
		end)
	end
	if props.onTextChange then
		local cb = props.onTextChange
		box:GetPropertyChangedSignal("Text"):Connect(function()
			cb(box.Text)
		end)
	end
	if props.onFocused then
		box.Focused:Connect(props.onFocused)
	end
	if props.onFocusLost then
		local cb = props.onFocusLost
		box.FocusLost:Connect(function(enterPressed)
			cb(enterPressed, box.Text)
		end)
	end

	mountChildren(box, children, false)
	return box
end

function UI.Viewport(props: ViewportProps, children: Children): Element
	local vp = Instance.new("ViewportFrame")
	applyBase(vp, props, props.bg == nil)
	if props.ambient ~= nil then
		bindProp(vp, "Ambient", props.ambient)
	end
	if props.lightColor ~= nil then
		bindProp(vp, "LightColor", props.lightColor)
	end
	if props.lightDirection ~= nil then
		bindProp(vp, "LightDirection", props.lightDirection)
	end
	if props.currentCamera ~= nil then
		bindProp(vp, "CurrentCamera", props.currentCamera)
	end
	if props.imageColor ~= nil then
		bindProp(vp, "ImageColor3", props.imageColor)
	end
	if props.imageTransparency ~= nil then
		bindProp(vp, "ImageTransparency", props.imageTransparency)
	end
	mountChildren(vp, children, false)
	return vp
end

function UI.Video(props: VideoProps, children: Children): Element
	local vf = Instance.new("VideoFrame")
	applyBase(vf, props, props.bg == nil)
	bindProp(vf, "Video", props.video)
	if props.playing ~= nil then
		bindProp(vf, "Playing", props.playing)
	end
	if props.looped ~= nil then
		bindProp(vf, "Looped", props.looped)
	end
	if props.volume ~= nil then
		bindProp(vf, "Volume", props.volume)
	end
	if props.timePosition ~= nil then
		bindProp(vf, "TimePosition", props.timePosition)
	end
	if props.onEnded then
		vf.Ended:Connect(props.onEnded)
	end
	mountChildren(vf, children, false)
	return vf
end

function UI.Path(props: PathProps): Element
	local p = Instance.new("Path2D")
	if props.name then
		p.Name = props.name
	end
	if props.color ~= nil then
		bindProp(p, "Color3", props.color)
	end
	if props.thickness ~= nil then
		bindProp(p, "Thickness", props.thickness)
	end
	if props.transparency ~= nil then
		bindProp(p, "Transparency", props.transparency)
	end
	if props.closed ~= nil then
		bindProp(p, "Closed", props.closed)
	end
	if props.visible ~= nil then
		bindProp(p, "Visible", props.visible)
	end
	if props.zIndex ~= nil then
		bindProp(p, "ZIndex", props.zIndex)
	end
	if props.points ~= nil then
		local pts = props.points
		if type(pts) == "table" and (pts :: any)._isState then
			local st: any = pts
			local function syncPoints()
				p:SetControlPoints(st:get())
			end
			if activeScope then
				activeScope.effect(syncPoints)
			else
				syncPoints()
			end
		else
			p:SetControlPoints(pts :: { Path2DControlPoint })
		end
	end
	if props.props then
		for k, v in pairs(props.props) do
			bindProp(p, k, v)
		end
	end
	return p
end

-- ━━ 8. Layer Collectors (ScreenGui, BillboardGui, SurfaceGui) ━━━━━━━━━━━━

function UI.Screen(props: ScreenProps, children: Children): ScreenGui
	local sg = Instance.new("ScreenGui")
	sg.Name = props.name or "Screen"
	sg.ResetOnSpawn = if props.resetOnSpawn ~= nil then props.resetOnSpawn else false
	sg.ZIndexBehavior = props.zIndexBehavior or Enum.ZIndexBehavior.Sibling
	if props.displayOrder ~= nil then
		bindProp(sg, "DisplayOrder", props.displayOrder)
	end
	if props.enabled ~= nil then
		bindProp(sg, "Enabled", props.enabled)
	end
	if props.ignoreGuiInset ~= nil then
		sg.IgnoreGuiInset = props.ignoreGuiInset
	end
	if props.screenInsets then
		sg.ScreenInsets = props.screenInsets
	end
	if props.safeAreaCompatibility then
		sg.SafeAreaCompatibility = props.safeAreaCompatibility
	end
	if props.styleSheet then
		UI.StyleLink(props.styleSheet).Parent = sg
	end
	if props.props then
		for k, v in pairs(props.props) do
			bindProp(sg, k, v)
		end
	end
	mountChildren(sg, children, false)
	return sg
end

function UI.Billboard(props: BillboardProps, children: Children): BillboardGui
	local bg = Instance.new("BillboardGui")
	bg.Name = props.name or "Billboard"
	bg.ResetOnSpawn = if props.resetOnSpawn ~= nil then props.resetOnSpawn else false
	bg.ZIndexBehavior = props.zIndexBehavior or Enum.ZIndexBehavior.Sibling
	if props.adornee ~= nil then
		bindProp(bg, "Adornee", props.adornee)
	end
	if props.size ~= nil then
		bindProp(bg, "Size", props.size)
	end
	if props.studsOffset ~= nil then
		bindProp(bg, "StudsOffset", props.studsOffset)
	end
	if props.studsOffsetWorldSpace ~= nil then
		bindProp(bg, "StudsOffsetWorldSpace", props.studsOffsetWorldSpace)
	end
	if props.extentsOffset ~= nil then
		bindProp(bg, "ExtentsOffset", props.extentsOffset)
	end
	if props.maxDistance ~= nil then
		bindProp(bg, "MaxDistance", props.maxDistance)
	end
	if props.alwaysOnTop ~= nil then
		bindProp(bg, "AlwaysOnTop", props.alwaysOnTop)
	end
	if props.active ~= nil then
		bindProp(bg, "Active", props.active)
	end
	if props.enabled ~= nil then
		bindProp(bg, "Enabled", props.enabled)
	end
	if props.clipsDescendants ~= nil then
		bg.ClipsDescendants = props.clipsDescendants
	end
	if props.lightInfluence ~= nil then
		bindProp(bg, "LightInfluence", props.lightInfluence)
	end
	if props.props then
		for k, v in pairs(props.props) do
			bindProp(bg, k, v)
		end
	end
	mountChildren(bg, children, false)
	return bg
end

function UI.Surface(props: SurfaceProps, children: Children): SurfaceGui
	local sg = Instance.new("SurfaceGui")
	sg.Name = props.name or "Surface"
	sg.ResetOnSpawn = if props.resetOnSpawn ~= nil then props.resetOnSpawn else false
	sg.ZIndexBehavior = props.zIndexBehavior or Enum.ZIndexBehavior.Sibling
	if props.adornee ~= nil then
		bindProp(sg, "Adornee", props.adornee)
	end
	if props.face then
		sg.Face = props.face
	end
	if props.canvasSize ~= nil then
		bindProp(sg, "CanvasSize", props.canvasSize)
	end
	if props.pixelsPerStud ~= nil then
		bindProp(sg, "PixelsPerStud", props.pixelsPerStud)
	end
	if props.sizingMode then
		sg.SizingMode = props.sizingMode
	end
	if props.alwaysOnTop ~= nil then
		bindProp(sg, "AlwaysOnTop", props.alwaysOnTop)
	end
	if props.active ~= nil then
		bindProp(sg, "Active", props.active)
	end
	if props.enabled ~= nil then
		bindProp(sg, "Enabled", props.enabled)
	end
	if props.clipsDescendants ~= nil then
		sg.ClipsDescendants = props.clipsDescendants
	end
	if props.lightInfluence ~= nil then
		bindProp(sg, "LightInfluence", props.lightInfluence)
	end
	if props.maxDistance ~= nil then
		bindProp(sg, "MaxDistance", props.maxDistance)
	end
	if props.zOffset ~= nil then
		bindProp(sg, "ZOffset", props.zOffset)
	end
	if props.props then
		for k, v in pairs(props.props) do
			bindProp(sg, k, v)
		end
	end
	mountChildren(sg, children, false)
	return sg
end

-- ━━ 9. Control Flow & Mounting ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

function UI.Show(condition: State<boolean>, renderWhenTrue: () -> Element, renderWhenFalse: (() -> Element)?): Element
	local holder = Instance.new("Frame")
	holder.Name = "Show"
	holder.BackgroundTransparency = 1
	holder.AutomaticSize = Enum.AutomaticSize.XY

	local currentBranch: boolean? = nil
	local child: Instance? = nil

	local function sync()
		local show = condition:get()
		if show == currentBranch then
			return
		end
		currentBranch = show
		if child then
			child:Destroy()
			child = nil
		end
		local renderer = if show then renderWhenTrue else renderWhenFalse
		if renderer then
			local created = renderer()
			created.Parent = holder
			child = created
		end
	end

	if activeScope then
		activeScope.effect(sync)
	else
		sync()
	end

	return holder
end

function UI.For<T>(listState: State<{ T }>, renderItem: (item: T, index: number) -> Element, layoutOpts: FlexProps?): Element
	local holder = Instance.new("Frame")
	holder.Name = "For"
	holder.BackgroundTransparency = 1
	holder.AutomaticSize = Enum.AutomaticSize.XY

	local opts = layoutOpts or {}
	local dir = if (opts :: any).direction == "horizontal" then Enum.FillDirection.Horizontal else Enum.FillDirection.Vertical
	UI.ListLayout(opts, dir).Parent = holder

	local rendered: { Instance } = {}

	local function sync()
		for i = 1, #rendered do
			rendered[i]:Destroy()
		end
		table.clear(rendered)

		local items = listState:get()
		for i = 1, #items do
			local inst = renderItem(items[i], i)
			if inst:IsA("GuiObject") and inst.LayoutOrder == 0 then
				inst.LayoutOrder = i
			end
			inst.Parent = holder
			table.insert(rendered, inst)
		end
	end

	if activeScope then
		activeScope.effect(sync)
	else
		sync()
	end

	return holder
end

function UI.scope(): Scope
	return createScope()
end

function UI.mount(
	parent: Instance,
	nameOrOptsOrBuilder: (string | MountOptions | ((scope: Scope) -> Instance)),
	maybeBuilder: ((scope: Scope) -> Instance)?
): () -> ()
	local screenGuiName: string? = nil
	local themeSheet: StyleSheet? = nil
	local builder: (scope: Scope) -> Instance

	if type(nameOrOptsOrBuilder) == "function" then
		builder = nameOrOptsOrBuilder
	elseif type(nameOrOptsOrBuilder) == "string" then
		screenGuiName = nameOrOptsOrBuilder
		builder = maybeBuilder :: any
	else
		local opts = nameOrOptsOrBuilder :: MountOptions
		screenGuiName = opts.name
		themeSheet = opts.theme
		builder = maybeBuilder :: any
	end
	assert(type(builder) == "function", "UI.mount requires a builder function")

	local rootScope = createScope()
	local prevScope = activeScope
	local prevTheme = activeThemeRules
	activeScope = rootScope
	activeThemeRules = if themeSheet then themeRuleMap[themeSheet] else prevTheme
	local ok, rootInstance = pcall(builder, rootScope)
	activeScope = prevScope
	activeThemeRules = prevTheme

	if not ok then
		rootScope:destroy()
		error(rootInstance, 2)
	end

	local mountedRoot: Instance
	if screenGuiName then
		local sg = UI.Screen({
			name = screenGuiName,
			styleSheet = themeSheet,
		}, if typeof(rootInstance) == "Instance" then { rootInstance } else nil)
		if themeSheet and not themeSheet.Parent then
			themeSheet.Parent = sg
		end
		sg.Parent = parent
		mountedRoot = sg
	else
		if typeof(rootInstance) == "Instance" then
			rootInstance.Parent = parent
		end
		if themeSheet then
			local collector = if parent:IsA("LayerCollector") then parent else parent:FindFirstAncestorOfClass("LayerCollector")
			local linkHost = collector or rootInstance
			if not themeSheet.Parent then
				themeSheet.Parent = linkHost
			end
			local link = UI.StyleLink(themeSheet)
			link.Parent = linkHost
			rootScope.onCleanup(function()
				link:Destroy()
			end)
		end
		mountedRoot = rootInstance
	end

	return function()
		rootScope:destroy()
		if typeof(mountedRoot) == "Instance" then
			mountedRoot:Destroy()
		end
	end
end

return UI
