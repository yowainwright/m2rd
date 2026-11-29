import { expectTypeOf, test } from 'vitest';
import type {
  CanvasBackground,
  GradientDirection,
  GraphCanvasSettings,
  GraphGradientSettings,
  GraphInput,
  GraphInputFormat,
  GraphPatternSettings,
  GraphShaderSettings,
  GraphTranslationSettings,
  GraphTranslationView,
  GraphWorkspace,
  NodeBorder,
  NodeShadow,
  NodeShape,
  NodeSurface,
} from '@/app/graph';

type ExpectedInput = {
  format: 'mermaid';
  id: string;
  source: string;
  updatedAt: string;
  version: number;
  workspaceId: string;
};

type ExpectedWorkspace = {
  activeInputId: string | null;
  activeTranslationId: string | null;
  id: string;
  name: string;
  updatedAt: string;
};

type ExpectedGradient = {
  colorA: string;
  colorB: string;
  direction: 'horizontal' | 'radial' | 'vertical';
  split: number;
};

type ExpectedPattern = {
  backgroundColor: string;
  color: string;
  density: number;
};

type ExpectedBackgroundColors = {
  aurora: { colorA: string; colorB: string; colorC: string };
  gradientMesh: { colorA: string; colorB: string };
};

type ExpectedSettings = {
  edgeAnimation: 'flow' | 'none' | 'pulse' | 'surge';
  edgeColor: string;
  edgeMarker: 'arrow' | 'arrowclosed' | 'none';
  edgeType: 'default' | 'smoothstep' | 'step' | 'straight';
  edgeWidth: number;
  fontFamily: string;
  inverseColor: string;
  nodeGradient: ExpectedGradient;
  nodeBorder: 'dashed' | 'dotted' | 'none' | 'solid';
  nodeShape: 'circle' | 'cylinder' | 'diamond' | 'rectangle' | 'square';
  nodeShadow: 'none' | 'soft' | 'strong';
  nodeSurface:
    | 'gradient'
    | 'pattern-diagonal'
    | 'pattern-dots'
    | 'pattern-grid'
    | 'pattern-polka-pin'
    | 'solid';
  primaryColor: string;
};

type ExpectedCanvas = {
  background:
    | 'aurora'
    | 'dot-pattern'
    | 'gradient'
    | 'gradient-mesh'
    | 'grid'
    | 'none'
    | 'pattern-checkerboard'
    | 'pattern-diamond'
    | 'pattern-diagonal'
    | 'pattern-polka-pin';
  gradient: ExpectedGradient;
  pattern: ExpectedPattern;
  shader: ExpectedBackgroundColors;
  gridVisible: boolean;
  locked: boolean;
  snapToGrid: boolean;
};

type ExpectedView = {
  canvas?: ExpectedCanvas;
  selection?: { edgeIds: string[]; nodeIds: string[] };
  viewport?: { x: number; y: number; zoom: number };
};

test('preserves writable input and workspace record contracts', () => {
  expectTypeOf<GraphInput>().toEqualTypeOf<ExpectedInput>();
  expectTypeOf<GraphWorkspace>().toEqualTypeOf<ExpectedWorkspace>();
});

test('preserves writable nested graph and canvas settings', () => {
  expectTypeOf<GraphGradientSettings>().toEqualTypeOf<ExpectedGradient>();
  expectTypeOf<GraphPatternSettings>().toEqualTypeOf<ExpectedPattern>();
  expectTypeOf<GraphShaderSettings>().toEqualTypeOf<ExpectedBackgroundColors>();
  expectTypeOf<GraphTranslationSettings>().toEqualTypeOf<ExpectedSettings>();
  expectTypeOf<GraphCanvasSettings>().toEqualTypeOf<ExpectedCanvas>();
});

test('preserves exported settings unions', () => {
  expectTypeOf<GraphInputFormat>().toEqualTypeOf<ExpectedInput['format']>();
  expectTypeOf<CanvasBackground>().toEqualTypeOf<ExpectedCanvas['background']>();
  expectTypeOf<GradientDirection>().toEqualTypeOf<ExpectedGradient['direction']>();
  expectTypeOf<NodeBorder>().toEqualTypeOf<ExpectedSettings['nodeBorder']>();
  expectTypeOf<NodeShape>().toEqualTypeOf<ExpectedSettings['nodeShape']>();
  expectTypeOf<NodeShadow>().toEqualTypeOf<ExpectedSettings['nodeShadow']>();
  expectTypeOf<NodeSurface>().toEqualTypeOf<ExpectedSettings['nodeSurface']>();
});

test('preserves optional view fields and mutable selection arrays', () => {
  expectTypeOf<GraphTranslationView>().toEqualTypeOf<ExpectedView>();
});
