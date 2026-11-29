'use client';

import { Field, FieldGroup, FieldLabel, FieldLegend, FieldSet } from '@/app/components/ui/field';
import { Input } from '@/app/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/app/components/ui/select';
import { Slider } from '@/app/components/ui/slider';
import { Switch } from '@/app/components/ui/switch';
import {
  EDGE_ANIMATION_OPTIONS,
  EDGE_MARKER_OPTIONS,
  EDGE_TYPE_OPTIONS,
  EDGE_WIDTH_LIMITS,
  CANVAS_BACKGROUND_OPTIONS,
  GRADIENT_DIRECTION_OPTIONS,
  NODE_BORDER_OPTIONS,
  NODE_SHAPE_OPTIONS,
  NODE_SHADOW_OPTIONS,
  NODE_SURFACE_OPTIONS,
  TOOLKIT_LABELS,
} from './constants';
import type { GraphGradientSettings, GraphPatternSettings } from '@/app/graph';
import type {
  CanvasToolProps,
  EdgeToolProps,
  GradientFieldsProps,
  GradientToolsProps,
  NodeToolProps,
  PatternToolsProps,
  PatternFieldsProps,
  ShaderColorFieldProps,
  ShaderToolsProps,
  SelectFieldProps,
} from './types';
import { createShaderColorHandler, getPatternPreviewStyle, isPatternBackground } from './utils';

export const NodeTools = (props: NodeToolProps) => {
  const showDetails = !props.fillOnly;
  const showGradient = showDetails && props.surfaceValue === 'gradient';
  return (
    <FieldSet className="gap-2">
      <FieldLegend className="mb-1 font-semibold" variant="label">
        {TOOLKIT_LABELS.nodes}
      </FieldLegend>
      <FieldGroup className="grid grid-cols-12 gap-x-3 gap-y-3">
        <ColorField
          id="node-fill"
          label={TOOLKIT_LABELS.fill}
          onChange={props.onFillUpdate}
          value={props.fillValue}
        />
        {showDetails && (
          <ColorField
            id="node-text"
            label={TOOLKIT_LABELS.text}
            onChange={props.onTextUpdate}
            value={props.textValue}
          />
        )}
        {showDetails && <NodeBorder {...props} />}
        {showDetails && <NodeShadow {...props} />}
        {!props.preserveSemantics && <NodeShape {...props} />}
        {showDetails && <NodeSurface {...props} />}
        {showGradient ? (
          <GradientTools
            gradient={props.gradient}
            idPrefix="node"
            onUpdate={props.onGradientUpdate}
          />
        ) : null}
      </FieldGroup>
    </FieldSet>
  );
};

export const EdgeTools = (props: EdgeToolProps) => {
  return (
    <FieldSet className="gap-2">
      <FieldLegend className="mb-1 font-semibold" variant="label">
        {TOOLKIT_LABELS.edges}
      </FieldLegend>
      <FieldGroup className="@container-normal grid grid-cols-12 gap-x-3 gap-y-3">
        {!props.preserveSemantics && <EdgeType {...props} />}
        {!props.preserveSemantics && <EdgeMarker {...props} />}
        {!props.preserveSemantics && <EdgeAnimation {...props} />}
        <ColorField
          id="edge-color"
          label={TOOLKIT_LABELS.color}
          onChange={props.onColorUpdate}
          value={props.colorValue}
        />
        <EdgeWidth {...props} />
      </FieldGroup>
    </FieldSet>
  );
};

export const CanvasTools = (props: CanvasToolProps) => {
  return (
    <FieldSet className="gap-2">
      <FieldLegend className="mb-1 font-semibold" variant="label">
        {TOOLKIT_LABELS.canvas}
      </FieldLegend>
      <FieldGroup className="grid grid-cols-12 gap-x-3 gap-y-3">
        <CanvasBackgroundField {...props} />
        <CanvasBackgroundSettings {...props} />
        <CanvasGrid {...props} />
        <CanvasSnap {...props} />
        <CanvasLock {...props} />
      </FieldGroup>
    </FieldSet>
  );
};

const NodeBorder = (props: NodeToolProps) => {
  const borders = NODE_BORDER_OPTIONS.map((option) => (
    <SelectItem key={option.value} value={option.value}>
      {option.label}
    </SelectItem>
  ));
  return (
    <SelectField
      id="node-border"
      label={TOOLKIT_LABELS.border}
      onValueChange={props.onBorderUpdate}
      value={props.borderValue}
    >
      {borders}
    </SelectField>
  );
};

const NodeShadow = (props: NodeToolProps) => {
  const shadows = NODE_SHADOW_OPTIONS.map((option) => (
    <SelectItem key={option.value} value={option.value}>
      {option.label}
    </SelectItem>
  ));
  return (
    <SelectField
      id="node-shadow"
      label={TOOLKIT_LABELS.shadow}
      onValueChange={props.onShadowUpdate}
      value={props.shadowValue}
    >
      {shadows}
    </SelectField>
  );
};

const NodeShape = (props: NodeToolProps) => {
  const shapes = NODE_SHAPE_OPTIONS.map((option) => (
    <SelectItem key={option.value} value={option.value}>
      {option.label}
    </SelectItem>
  ));
  return (
    <SelectField
      id="node-shape"
      label={TOOLKIT_LABELS.shape}
      onValueChange={props.onShapeUpdate}
      value={props.shapeValue}
    >
      {shapes}
    </SelectField>
  );
};

const NodeSurface = (props: NodeToolProps) => {
  const surfaces = NODE_SURFACE_OPTIONS.map((option) => (
    <SelectItem key={option.value} value={option.value}>
      <span className="flex items-center gap-2">
        <span
          aria-hidden="true"
          className="size-4 shrink-0 rounded-sm border"
          style={getPatternPreviewStyle(option.value, option.preview)}
        />
        {option.label}
      </span>
    </SelectItem>
  ));
  return (
    <SelectField
      id="node-surface"
      label={TOOLKIT_LABELS.surface}
      onValueChange={props.onSurfaceUpdate}
      value={props.surfaceValue}
    >
      {surfaces}
    </SelectField>
  );
};

const EdgeType = (props: EdgeToolProps) => {
  const types = EDGE_TYPE_OPTIONS.map((option) => (
    <SelectItem key={option.value} value={option.value}>
      {option.label}
    </SelectItem>
  ));
  return (
    <SelectField
      id="edge-type"
      label={TOOLKIT_LABELS.type}
      onValueChange={props.onTypeUpdate}
      value={props.typeValue}
      triggerClassName="h-8 gap-1 px-2 text-xs [&>span]:min-w-0 [&>svg]:shrink-0"
      contentClassName="w-max whitespace-nowrap"
    >
      {types}
    </SelectField>
  );
};

const EdgeMarker = (props: EdgeToolProps) => {
  const markers = EDGE_MARKER_OPTIONS.map((option) => (
    <SelectItem key={option.value} value={option.value}>
      {option.label}
    </SelectItem>
  ));
  return (
    <SelectField
      id="edge-marker"
      label={TOOLKIT_LABELS.marker}
      onValueChange={props.onMarkerUpdate}
      value={props.markerValue}
      triggerClassName="h-8 gap-1 px-2 text-xs [&>span]:min-w-0 [&>svg]:shrink-0"
      contentClassName="w-max whitespace-nowrap"
    >
      {markers}
    </SelectField>
  );
};

const EdgeAnimation = (props: EdgeToolProps) => {
  const animations = EDGE_ANIMATION_OPTIONS.map((option) => (
    <SelectItem key={option.value} value={option.value}>
      {option.label}
    </SelectItem>
  ));
  return (
    <SelectField
      id="edge-animation"
      label={TOOLKIT_LABELS.animation}
      onValueChange={props.onAnimationUpdate}
      value={props.animationValue}
      triggerClassName="h-8 gap-1 px-2 text-xs [&>span]:min-w-0 [&>svg]:shrink-0"
      contentClassName="w-max whitespace-nowrap"
    >
      {animations}
    </SelectField>
  );
};

const EdgeWidth = (props: EdgeToolProps) => {
  return (
    <Field className="col-span-3 min-w-0 gap-1">
      <FieldLabel className="text-xs" htmlFor="edge-width" id="edge-width-label">
        {TOOLKIT_LABELS.width}
      </FieldLabel>
      <Input
        className="h-8 px-2 text-xs"
        id="edge-width"
        max={EDGE_WIDTH_LIMITS.maximum}
        min={EDGE_WIDTH_LIMITS.minimum}
        onChange={props.onWidthUpdate}
        step={1}
        type="number"
        value={props.widthValue}
      />
    </Field>
  );
};

const CanvasBackgroundField = (props: CanvasToolProps) => {
  const backgrounds = CANVAS_BACKGROUND_OPTIONS.map((option) => (
    <SelectItem key={option.value} value={option.value}>
      <span className="flex items-center gap-2">
        <span
          aria-hidden="true"
          className="size-4 shrink-0 rounded-sm border"
          style={getPatternPreviewStyle(option.value, option.preview)}
        />
        {option.label}
      </span>
    </SelectItem>
  ));
  return (
    <SelectField
      id="canvas-background"
      label={TOOLKIT_LABELS.background}
      onValueChange={props.onBackgroundUpdate}
      value={props.settings.background}
    >
      {backgrounds}
    </SelectField>
  );
};

const CanvasGrid = (props: CanvasToolProps) => {
  const toggleClassName = isPatternBackground(props.settings.background)
    ? 'col-span-6'
    : 'col-span-4';
  return (
    <Field className={toggleClassName} orientation="horizontal">
      <FieldLabel className="text-xs" htmlFor="canvas-grid">
        {TOOLKIT_LABELS.grid}
      </FieldLabel>
      <Switch
        checked={props.settings.gridVisible}
        id="canvas-grid"
        onCheckedChange={props.onGridUpdate}
      />
    </Field>
  );
};

const CanvasSnap = (props: CanvasToolProps) => {
  const toggleClassName = isPatternBackground(props.settings.background)
    ? 'col-span-6'
    : 'col-span-4';
  return (
    <Field className={toggleClassName} orientation="horizontal">
      <FieldLabel className="text-xs" htmlFor="canvas-snap">
        {TOOLKIT_LABELS.snap}
      </FieldLabel>
      <Switch
        checked={props.settings.snapToGrid}
        id="canvas-snap"
        onCheckedChange={props.onSnapUpdate}
      />
    </Field>
  );
};

const CanvasLock = (props: CanvasToolProps) => {
  const toggleClassName = isPatternBackground(props.settings.background)
    ? 'col-span-6'
    : 'col-span-4';
  return (
    <Field className={toggleClassName} orientation="horizontal">
      <FieldLabel className="text-xs" htmlFor="canvas-lock">
        {TOOLKIT_LABELS.lock}
      </FieldLabel>
      <Switch
        checked={props.settings.locked}
        id="canvas-lock"
        onCheckedChange={props.onLockUpdate}
        title={TOOLKIT_LABELS.lockDescription}
      />
    </Field>
  );
};

const CanvasBackgroundSettings = (props: CanvasToolProps) => {
  const isAuroraBackground = props.settings.background === 'aurora';
  const isMeshBackground = props.settings.background === 'gradient-mesh';
  const hasBackgroundColors = isAuroraBackground || isMeshBackground;
  const showPattern = isPatternBackground(props.settings.background);

  return (
    <>
      {props.settings.background === 'gradient' ? (
        <GradientTools
          gradient={props.gradient}
          idPrefix="canvas"
          onUpdate={props.onGradientUpdate}
        />
      ) : null}
      {hasBackgroundColors ? (
        <BackgroundColors
          background={props.settings.background}
          onUpdate={props.onShaderUpdate}
          shader={props.shader}
        />
      ) : null}
      {showPattern ? (
        <PatternTools idPrefix="canvas" onUpdate={props.onPatternUpdate} pattern={props.pattern} />
      ) : null}
    </>
  );
};

const GradientTools = ({ gradient, idPrefix, onUpdate }: GradientToolsProps) => {
  const updateGradient = (update: Partial<GraphGradientSettings>) => {
    onUpdate(Object.assign({}, gradient, update));
  };
  const fields = { gradient, idPrefix, updateGradient };
  return (
    <>
      <GradientColors {...fields} />
      <GradientDirection {...fields} />
      <GradientBalance {...fields} />
    </>
  );
};

const GradientColors = ({ gradient, idPrefix, updateGradient }: GradientFieldsProps) => {
  const colorAId = `${idPrefix}-gradient-color-a`;
  const colorBId = `${idPrefix}-gradient-color-b`;
  return (
    <>
      <ColorField
        id={colorAId}
        label={TOOLKIT_LABELS.gradientColorA}
        value={gradient.colorA}
        onChange={(event) => updateGradient({ colorA: event.target.value })}
      />
      <ColorField
        id={colorBId}
        label={TOOLKIT_LABELS.gradientColorB}
        value={gradient.colorB}
        onChange={(event) => updateGradient({ colorB: event.target.value })}
      />
    </>
  );
};

const GradientDirection = ({ gradient, idPrefix, updateGradient }: GradientFieldsProps) => {
  const directionId = `${idPrefix}-gradient-direction`;
  const handleDirectionUpdate = (value: string) => {
    const option = GRADIENT_DIRECTION_OPTIONS.find((item) => item.value === value);
    if (option) updateGradient({ direction: option.value });
  };
  return (
    <SelectField
      id={directionId}
      label={TOOLKIT_LABELS.gradientDirection}
      onValueChange={handleDirectionUpdate}
      value={gradient.direction}
    >
      {GRADIENT_DIRECTION_OPTIONS.map((option) => (
        <SelectItem key={option.value} value={option.value}>
          {option.label}
        </SelectItem>
      ))}
    </SelectField>
  );
};

const GradientBalance = ({ gradient, idPrefix, updateGradient }: GradientFieldsProps) => {
  const split = Math.min(100, Math.max(0, gradient.split));
  const balanceId = `${idPrefix}-gradient-balance`;
  const handleSplitUpdate = (values: number[]) => {
    const [nextSplit] = values;
    if (nextSplit !== undefined) updateGradient({ split: nextSplit });
  };
  return (
    <Field className="col-span-6 min-w-0 gap-1">
      <FieldLabel className="justify-between text-xs" htmlFor={balanceId}>
        <span>{TOOLKIT_LABELS.gradientBalance}</span>
        <span className="text-muted-foreground">
          {split}% / {100 - split}%
        </span>
      </FieldLabel>
      <Slider
        aria-label={TOOLKIT_LABELS.gradientBalance}
        id={balanceId}
        max={100}
        min={0}
        onValueChange={handleSplitUpdate}
        step={1}
        value={[split]}
      />
    </Field>
  );
};

const PatternTools = ({ idPrefix, onUpdate, pattern }: PatternToolsProps) => {
  const updatePattern = (update: Partial<GraphPatternSettings>) => {
    onUpdate(Object.assign({}, pattern, update));
  };
  const fields = { idPrefix, pattern, updatePattern };
  return (
    <>
      <PatternColors {...fields} />
      <PatternDensity {...fields} />
    </>
  );
};

const PatternColors = ({ idPrefix, pattern, updatePattern }: PatternFieldsProps) => {
  const colorId = `${idPrefix}-pattern-color`;
  const backgroundColorId = `${idPrefix}-pattern-background-color`;
  return (
    <>
      <ColorField
        id={colorId}
        label={TOOLKIT_LABELS.patternColor}
        value={pattern.color}
        onChange={(event) => updatePattern({ color: event.target.value })}
      />
      <ColorField
        id={backgroundColorId}
        label={TOOLKIT_LABELS.patternBackgroundColor}
        value={pattern.backgroundColor}
        onChange={(event) => updatePattern({ backgroundColor: event.target.value })}
      />
    </>
  );
};

const PatternDensity = ({ idPrefix, pattern, updatePattern }: PatternFieldsProps) => {
  const densityId = `${idPrefix}-pattern-density`;
  const density = Math.min(100, Math.max(0, pattern.density));
  return (
    <Field className="col-span-6 min-w-0 gap-1">
      <FieldLabel className="justify-between text-xs" htmlFor={densityId}>
        <span>{TOOLKIT_LABELS.patternDensity}</span>
        <span className="text-muted-foreground">{density}%</span>
      </FieldLabel>
      <Slider
        aria-label={TOOLKIT_LABELS.patternDensity}
        id={densityId}
        max={100}
        min={0}
        onValueChange={(values) => {
          const [nextDensity] = values;
          if (nextDensity !== undefined) updatePattern({ density: nextDensity });
        }}
        step={1}
        value={[density]}
      />
    </Field>
  );
};

const BackgroundColors = ({ background, onUpdate, shader }: ShaderToolsProps) => {
  const isAurora = background === 'aurora';
  const colors = isAurora ? shader.aurora : shader.gradientMesh;
  const handleColorAUpdate = createShaderColorHandler(shader, isAurora, 'colorA', onUpdate);
  const handleColorBUpdate = createShaderColorHandler(shader, isAurora, 'colorB', onUpdate);
  const handleColorCUpdate = createShaderColorHandler(shader, isAurora, 'colorC', onUpdate);
  const colorCField = isAurora ? (
    <ColorField
      id="canvas-shader-color-c"
      label={TOOLKIT_LABELS.shaderColorC}
      onChange={handleColorCUpdate}
      value={shader.aurora.colorC}
    />
  ) : null;

  return (
    <>
      <ColorField
        id="canvas-shader-color-a"
        label={TOOLKIT_LABELS.shaderColorA}
        onChange={handleColorAUpdate}
        value={colors.colorA}
      />
      <ColorField
        id="canvas-shader-color-b"
        label={TOOLKIT_LABELS.shaderColorB}
        onChange={handleColorBUpdate}
        value={colors.colorB}
      />
      {colorCField}
    </>
  );
};

const ColorField = ({ id, label, onChange, value }: ShaderColorFieldProps) => (
  <Field className="col-span-3 min-w-0 gap-1">
    <FieldLabel className="text-xs" htmlFor={id}>
      {label}
    </FieldLabel>
    <Input
      className="h-8 cursor-pointer p-0.5"
      id={id}
      type="color"
      value={value}
      onChange={onChange}
    />
  </Field>
);

const SelectField = (props: SelectFieldProps) => {
  const triggerClassName = props.triggerClassName ?? 'h-8 px-2 text-xs';
  return (
    <Field className="col-span-6 min-w-0 gap-1">
      <FieldLabel className="text-xs" htmlFor={props.id}>
        {props.label}
      </FieldLabel>
      <Select onValueChange={props.onValueChange} value={props.value}>
        <SelectTrigger className={triggerClassName} id={props.id}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent className={props.contentClassName}>{props.children}</SelectContent>
      </Select>
    </Field>
  );
};
