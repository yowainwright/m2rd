import { Schema } from 'effect';
import mermaid from 'mermaid';
import mermaidMetadata from 'mermaid/package.json' with { type: 'json' };
import { Position, type Edge, type Node } from 'reactflow';
import { SURGE_EDGE_TYPE } from '../constants';
import { createLayoutHost } from '../state';
import { getText } from '../svg/utils';
import { GraphRenderError, type TranslationSettings } from '../types';
import {
  createNodeStyle,
  createEdgeStyle,
  createEdgeMarker,
  getEdgeType,
  getEdgeAnimated,
  getEdgeAnimationClassName,
} from '../utils';
import { FlowLayout } from './constants';

type FlowEdge = (typeof FlowLayout.Type.edges)[number];

export const renderFlowchart = async (
  id: string,
  source: string,
  settings: TranslationSettings,
) => {
  const host = createLayoutHost(id, settings.fontFamily);
  try {
    const diagram = await mermaid.mermaidAPI.getDiagramFromText(source);
    await diagram.render(id, mermaidMetadata.version);
    const db = diagram.db;
    const getData = 'getData' in db ? db.getData : undefined;
    if (typeof getData !== 'function') throw compatibilityError();
    const layout = Schema.decodeUnknownSync(FlowLayout)(getData.call(db));
    const getDirection = 'getDirection' in db ? db.getDirection : undefined;
    const direction = typeof getDirection === 'function' ? getDirection.call(db) : undefined;
    return createElements(host, id, { ...layout, direction }, settings);
  } finally {
    host.remove();
  }
};

const createElements = (
  host: Element,
  id: string,
  layout: typeof FlowLayout.Type & { direction: unknown },
  settings: TranslationSettings,
) => {
  const graphics = new Map(
    Array.from(host.querySelectorAll<SVGGraphicsElement>('.node, .cluster'), (element) => [
      element.id,
      element,
    ]),
  );
  const endpoints = new Set(layout.edges.flatMap((edge) => [edge.start, edge.end]));
  const visible = layout.nodes.filter((node) => !node.isGroup || endpoints.has(node.id));
  const sides = handlePositions(layout.direction);
  const nodes = visible.map((node) => {
    const graphic = graphics.get(`${id}-${node.domId || node.id}`);
    if (!graphic) throw compatibilityError();
    return createFlowNode(graphic, node.id, sides, settings);
  });
  const ids = new Set(nodes.map((node) => node.id));
  const edges = layout.edges.map((edge, index) => {
    const missingEndpoint = !ids.has(edge.start) || !ids.has(edge.end);
    if (missingEndpoint) throw compatibilityError();
    return createFlowEdge(edge, index, settings);
  });
  return { nodes, edges };
};

const handlePositions = (direction: unknown) => {
  if (direction === 'LR') return { sourcePosition: Position.Right, targetPosition: Position.Left };
  if (direction === 'RL') return { sourcePosition: Position.Left, targetPosition: Position.Right };
  if (direction === 'BT') return { sourcePosition: Position.Top, targetPosition: Position.Bottom };
  return { sourcePosition: Position.Bottom, targetPosition: Position.Top };
};

const createFlowNode = (
  element: SVGGraphicsElement,
  id: string,
  sides: ReturnType<typeof handlePositions>,
  settings: TranslationSettings,
): Node => {
  const root = element.ownerSVGElement?.getCTM();
  const matrix = element.getCTM();
  const missingMatrix = !root || !matrix;
  if (missingMatrix) throw compatibilityError();
  const box = element.getBBox();
  const point = new DOMPoint(box.x, box.y).matrixTransform(root.inverse().multiply(matrix));
  const position = { x: point.x, y: point.y };
  const label = getText(element, '.nodeLabel, .cluster-label, .label text') || id;
  const style = createNodeStyle(settings);
  if (settings.nodeShape === 'rectangle') style.width = box.width;
  return { id, data: { label }, position, style, ...sides };
};

const createFlowEdge = (edge: FlowEdge, index: number, settings: TranslationSettings): Edge => {
  const isSurge = settings.edgeAnimation === 'surge';
  const data = isSurge ? { edgeType: settings.edgeType } : undefined;
  const type = isSurge ? SURGE_EDGE_TYPE : getEdgeType(settings);
  return {
    id: `edge-${index}`,
    source: edge.start,
    target: edge.end,
    label: edge.label,
    animated: getEdgeAnimated(settings),
    className: getEdgeAnimationClassName(settings),
    data,
    markerEnd: createEdgeMarker(settings.edgeMarker, settings.edgeColor),
    style: createEdgeStyle(settings),
    type,
  };
};

const compatibilityError = () =>
  new GraphRenderError(
    'unsupported',
    'Could not match the flowchart relationships to its rendered nodes.',
    'flowchart',
  );
