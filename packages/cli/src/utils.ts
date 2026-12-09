import { readFile, writeFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { createElement } from 'react';
import { Text, renderToString } from 'ink';
import { Effect } from 'effect';
import type { Result } from 'effect';
import { Lexer } from 'marked';
import type { Token, Tokens } from 'marked';
import { Panel } from '@/app/components/ui/panel';
import createDOMPurify from 'dompurify';
import { JSDOM } from 'jsdom';
import { createHTMLWindow } from 'svgdom';
import mermaid from 'mermaid';
import type { MermaidConfig } from 'mermaid';
import mermaidMetadata from 'mermaid/package.json' with { type: 'json' };
import { DEFAULT_WIDTH, MAX_WIDTH, MIN_WIDTH, MERMAID_RENDER_ID } from './constants';
import { renderFlowchart } from './renders/flowchart';
import { renderSequence } from './renders/sequence';
import { renderState } from './renders/state';
import { showViewer } from './viewer';
import { svgTheme } from './themes/mermaid/constants';
import type { CliDiagram, CliOptions, RenderedMermaid } from './types';
import { shareDiagram } from './auth';
import { launchBrowser } from './browser';
import { confirmShare } from './confirm';

export const errorMessage = (cause: unknown): string => {
  if (cause instanceof Error) return cleanText(cause.message);
  return cleanText(String(cause));
};

export const readInput = (path?: string, allowEmpty = false, allowInline = false) => {
  const inputRequired = !path && process.stdin.isTTY;
  if (inputRequired)
    return Effect.fail('Input required. Pipe Mermaid or Markdown text, or provide a file.');
  const read = path ? () => readFileOrSource(path, allowInline) : readStdin;
  return Effect.tryPromise({ try: read, catch: errorMessage }).pipe(
    Effect.filterOrFail(
      (value) => allowEmpty || value.trim().length > 0,
      () => 'Input is empty. Provide Mermaid text.',
    ),
  );
};

export const renderDiagram = (source: string, options: CliOptions) =>
  renderMermaid(source).pipe(
    Effect.flatMap((diagram) => {
      if (diagram.family === 'sequence') return renderSequence(diagram, options);
      if (diagram.family === 'state') return renderState(diagram, options);
      return renderFlowchart(diagram, options);
    }),
  );

export const renderMermaid = (source: string) =>
  Effect.tryPromise({ try: () => renderMermaidSource(source), catch: errorMessage });

export const exportSvg = (source: string, output: string) =>
  Effect.tryPromise({ try: () => renderSvgSource(source), catch: errorMessage }).pipe(
    Effect.flatMap((svg) =>
      Effect.tryPromise({
        try: () => writeFile(output, svg, { encoding: 'utf8', flag: 'wx' }),
        catch: errorMessage,
      }),
    ),
  );

export const runCli = (paths: string | string[] | undefined, options: CliOptions) => {
  const web = options.open || options.share;
  return readDiagrams(paths, web).pipe(
    Effect.flatMap((diagrams) => presentDiagrams(diagrams, options)),
  );
};

export const readDiagrams = (input: string | string[] | undefined, allowInline = false) => {
  const paths = Array.isArray(input) ? input : [input];
  const inputs = paths.length > 0 ? paths : [undefined];
  return Effect.forEach(inputs, (path) => readDocument(path, allowInline), { concurrency: 1 }).pipe(
    Effect.map((documents) => documents.flat()),
    Effect.filterOrFail(
      (diagrams) => diagrams.length > 0,
      () => 'No Mermaid diagrams found. Add a fenced mermaid block or pipe Mermaid text.',
    ),
  );
};

export const formatError = (message: string) => {
  const width = Math.max(MIN_WIDTH, Math.min(process.stderr.columns || DEFAULT_WIDTH, MAX_WIDTH));
  const title = createElement(Text, { bold: true, color: 'red' }, 'm2rd');
  const text = createElement(Text, null, cleanText(message));
  const panel = createElement(Panel, { borderColor: 'red', width }, title, text);
  return renderToString(panel, { columns: width });
};

export const cleanText = (value: string) => {
  const lines = stripVTControlCharacters(value).split('\n');
  return lines
    .map((line) => line.replace(/\p{Cc}/gu, ' '))
    .join('\n')
    .trim();
};

export const renderSvgSource = async (source: string) => {
  const sanitizingWindow = initializeMermaid(svgTheme);
  try {
    const rendered = await mermaid.render('m2rd-image', source);
    return rendered.svg;
  } finally {
    sanitizingWindow.close();
  }
};

export const initializeMermaid = (config: MermaidConfig = {}) => {
  const sanitizingWindow = new JSDOM('').window;
  Object.assign(createDOMPurify, createDOMPurify(sanitizingWindow));
  const window = createHTMLWindow();
  Object.assign(window, { Error, Math, Array, Function, Map, CSS: sanitizingWindow.CSS });
  const pointFactory = window.document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  Object.assign(globalThis, {
    window,
    document: window.document,
    CSSStyleSheet: sanitizingWindow.CSSStyleSheet,
    DOMPoint: function SvgDomPoint(x = 0, y = 0) {
      const point = pointFactory.createSVGPoint();
      point.x = x;
      point.y = y;
      return point;
    },
    CSS: sanitizingWindow.CSS,
    SVGElement: Reflect.get(window, 'SVGElement'),
    SVGGraphicsElement: Reflect.get(window, 'SVGGraphicsElement'),
    getComputedStyle: getSvgComputedStyle(sanitizingWindow),
  });
  enableParentElement();
  enableRootSvgMatrix(window);
  mermaid.initialize(
    Object.assign({}, config, {
      startOnLoad: false,
      securityLevel: 'strict',
      htmlLabels: false,
      flowchart: { htmlLabels: false },
      suppressErrorRendering: true,
    }),
  );
  return sanitizingWindow;
};

const renderMermaidSource = async (source: string): Promise<RenderedMermaid> => {
  const sanitizingWindow = initializeMermaid();
  try {
    const parsed = await mermaid.parse(source);
    if (parsed.diagramType === 'stateDiagram') return await renderStateSource(source);
    const flowchart = parsed.diagramType.startsWith('flowchart');
    const supported = flowchart || parsed.diagramType === 'sequence';
    if (!supported) throw new Error(`The CLI preview does not support ${parsed.diagramType} yet.`);
    const family = flowchart ? 'flowchart' : 'sequence';
    const data = await readDiagramData(source, family);
    const rendered = await mermaid.render(MERMAID_RENDER_ID, source);
    const svg = new JSDOM(rendered.svg, { contentType: 'image/svg+xml' }).window.document;
    return { family, svg, data };
  } finally {
    sanitizingWindow.close();
  }
};

const readDiagramData = async (source: string, family: RenderedMermaid['family']) => {
  const diagram = await mermaid.mermaidAPI.getDiagramFromText(source);
  if (family === 'sequence') {
    validateSequenceData(diagram.db);
    return undefined;
  }
  const getData = 'getData' in diagram.db ? diagram.db.getData : undefined;
  if (typeof getData !== 'function') throw new Error('Mermaid did not expose diagram data.');
  return getData.call(diagram.db) as unknown;
};

const validateSequenceData = (db: object) => {
  const collections = ['getBoxes', 'getCreatedActors', 'getDestroyedActors'];
  const unsupported = collections.some((name) => {
    const read = Reflect.get(db, name);
    if (typeof read !== 'function') throw new Error(`Missing Mermaid sequence API: ${name}.`);
    const entries: unknown = read.call(db);
    if (entries instanceof Map) return entries.size > 0;
    const populated = Array.isArray(entries) && entries.length > 0;
    return populated;
  });
  if (unsupported)
    throw new Error(
      'Sequence participant groups and creation/destruction are not supported in this preview yet.',
    );
};

const renderStateSource = async (source: string): Promise<RenderedMermaid> => {
  const host = document.createElement('div');
  const element = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  element.id = MERMAID_RENDER_ID;
  element.append(document.createElementNS('http://www.w3.org/2000/svg', 'g'));
  host.append(element);
  document.body.append(host);
  try {
    const diagram = await mermaid.mermaidAPI.getDiagramFromText(source);
    await diagram.render(MERMAID_RENDER_ID, mermaidMetadata.version);
    const getData = 'getData' in diagram.db ? diagram.db.getData : undefined;
    if (typeof getData !== 'function') throw new Error('Mermaid did not expose state data.');
    const data: unknown = getData.call(diagram.db);
    const svg = new JSDOM(element.outerHTML, { contentType: 'image/svg+xml' }).window.document;
    return { family: 'state', svg, data };
  } finally {
    host.remove();
  }
};

const enableParentElement = () => {
  const NodeConstructor: typeof Node = Reflect.get(window, 'Node');
  const prototype = NodeConstructor.prototype;
  if ('parentElement' in prototype) return;
  Object.defineProperty(prototype, 'parentElement', {
    configurable: true,
    get(this: Element) {
      const parent = this.parentNode;
      if (parent?.nodeType === 1) return parent;
      return null;
    },
  });
};

const enableRootSvgMatrix = (window: Window) => {
  const constructor = Reflect.get(window, 'SVGSVGElement');
  const prototype = constructor.prototype;
  const getChildMatrix = Reflect.get(prototype, 'getCTM');
  prototype.getCTM = function (this: SVGSVGElement) {
    if (this.ownerSVGElement) return getChildMatrix.call(this);
    return this.getScreenCTM();
  };
};

const getSvgComputedStyle = (dom: JSDOM['window']) => {
  const elements = new WeakMap<Element, Element>();
  return (element: SVGGraphicsElement) => {
    const original = element.ownerSVGElement ?? element;
    if (!elements.has(original)) mirrorSvgStyles(original, dom.document, elements);
    const mirror = elements.get(element) ?? dom.document.body;
    return dom.getComputedStyle(mirror);
  };
};

const mirrorSvgStyles = (svg: Element, document: Document, elements: WeakMap<Element, Element>) => {
  const container = document.createElement('div');
  container.innerHTML = svg.outerHTML;
  const copy = container.firstElementChild;
  if (!copy) return;
  document.body.replaceChildren(container);
  const sheet = document.createElement('style');
  const rules = Array.from(copy.querySelectorAll('style'), (style) => style.textContent);
  sheet.textContent = rules.join('\n');
  document.head.replaceChildren(sheet);
  const originals = svg.querySelectorAll('*');
  const mirrors = copy.querySelectorAll('*');
  elements.set(svg, copy);
  Array.from(originals).forEach((element, index) => {
    const mirror = mirrors[index];
    if (mirror) elements.set(element, mirror);
  });
};

const readStdin = async () => {
  process.stdin.setEncoding('utf8');
  const chunks = await process.stdin.toArray();
  return chunks.join('');
};

const readFileOrSource = async (path: string, allowInline: boolean) => {
  try {
    return await readFile(path, 'utf8');
  } catch (cause) {
    const code = cause instanceof Error ? Reflect.get(cause, 'code') : undefined;
    const unavailable = code === 'ENOENT' || code === 'ENAMETOOLONG';
    const inline = allowInline && unavailable;
    if (!inline) throw cause;
    try {
      await validateMermaidSource(path);
      return path;
    } catch {
      throw cause;
    }
  }
};

const tokenDiagrams = (token: Token): string[] => {
  if (token.type === 'blockquote') return mermaidBlocks(token.tokens ?? []);
  if (token.type === 'list')
    return token.items.flatMap((item: Tokens.ListItem) => mermaidBlocks(item.tokens));
  if (token.type !== 'code') return [];
  const language = token.lang?.trim().split(/\s+/)[0];
  if (language !== 'mermaid') return [];
  return [token.text];
};

const readDocument = (path?: string, allowInline = false) =>
  readInput(path, isMarkdown(path), allowInline).pipe(
    Effect.flatMap((source) => {
      const inline = allowInline && source === path;
      const label = inline ? undefined : path;
      return Effect.try({ try: () => extractDiagrams(source, label), catch: errorMessage });
    }),
  );

const extractDiagrams = (source: string, path?: string): CliDiagram[] => {
  const blocks = mermaidBlocks(Lexer.lex(source));
  const markdown = isMarkdown(path) || blocks.length > 0;
  const sources = markdown ? blocks : [source];
  const label = cleanText(path ?? 'stdin');
  return sources.map((source) => ({ source, label }));
};

const mermaidBlocks = (tokens: Token[]): string[] => tokens.flatMap(tokenDiagrams);

const isMarkdown = (path = '') => /\.(md|markdown)$/i.test(extname(path));

const presentDiagrams = (diagrams: CliDiagram[], options: CliOptions) => {
  const web = options.open || options.share;
  if (web) return presentWebDiagram(diagrams, options);
  if (options.output) {
    if (diagrams.length !== 1)
      return Effect.fail('--output requires exactly one diagram. Provide a single Mermaid block.');
    return exportSvg(diagrams[0].source, options.output);
  }
  return Effect.forEach(diagrams, (diagram) => renderDocumentDiagram(diagram, options), {
    concurrency: 1,
  }).pipe(Effect.flatMap((rendered) => presentRenderedDiagrams(rendered, options.ascii)));
};

const presentWebDiagram = (diagrams: CliDiagram[], options: CliOptions) =>
  Effect.gen(function* () {
    const share = options.share ?? false;
    const mode = share ? '--share' : '--open';
    if (diagrams.length !== 1)
      return yield* Effect.fail(
        `${mode} requires exactly one diagram. Provide a single Mermaid block.`,
      );
    const source = diagrams[0].source;
    yield* Effect.tryPromise({ try: () => validateMermaidSource(source), catch: errorMessage });
    if (share) {
      const accepted = yield* confirmShare(options.yes).pipe(Effect.mapError(errorMessage));
      if (!accepted) return;
      return yield* shareDiagram(source).pipe(Effect.mapError(errorMessage));
    }
    const url = new URL('https://jeffry.in/m2rd/');
    url.hash = new URLSearchParams({ source }).toString();
    process.stderr.write(`If the browser does not open, use this URL:\n${url.href}\n`);
    yield* launchBrowser(url).pipe(Effect.mapError(errorMessage));
  });

const validateMermaidSource = async (source: string) => {
  const window = initializeMermaid();
  try {
    await mermaid.parse(source);
  } finally {
    window.close();
  }
};

const renderDocumentDiagram = ({ source, label }: CliDiagram, options: CliOptions) =>
  renderDiagram(source, options).pipe(
    Effect.mapError((error) => `${label}: ${error}`),
    Effect.result,
    Effect.map((result) => ({ result, label })),
  );

const presentRenderedDiagrams = (
  rendered: { result: Result.Result<string, string>; label: string }[],
  ascii: boolean,
) => {
  const failures = rendered.flatMap(({ result }) => {
    if (result._tag === 'Failure') return [result.failure];
    return [];
  });
  if (failures.length === rendered.length) return Effect.fail(failures.join('\n'));
  const views = rendered.map(({ result, label }) => {
    const diagram =
      result._tag === 'Success' ? result.success : `Unable to render diagram:\n${result.failure}`;
    return { diagram, label };
  });
  return showViewer(views, ascii);
};
