import type { Entry, Term } from '../text/lexicon.js';
import { canonical } from '../text/source.js';
import type { Source, Span } from '../text/source.js';
import type { Segment } from '../text/segments.js';
import type { Extent, Issue, LayerRelation, LayerRole, Mode } from './model.js';

export interface LayerNode {
  code: string;
  role: LayerRole;
  aliases: string[];
  parent?: string;
  covers: string[];
  label: string;
}

const rolePatterns: ReadonlyArray<readonly [RegExp, LayerRole]> = [
  [/芯材|本体|基体|芯料|内芯|主体料/, 'body'],
  [/覆层|表层|表面层|涂层|覆盖层|包层|外层/, 'coating'],
  [/底面|底部|背面|顶面|顶部|侧面|端面|切面|局部区域|区域/, 'region']
];

export function inferLayerRole(code: string, aliases: string[]): LayerRole {
  const haystack = code + ' ' + aliases.join(' ');
  for (const [pattern, role] of rolePatterns) {
    if (pattern.test(haystack)) {
      return role;
    }
  }
  return 'region';
}

/**
 * 层关系图：节点是同一部件内的本体/覆层/具名区域，边保存字典登记的
 * 从属（parent）与包覆（covers）关系；未显式声明包覆的覆层按角色补一条
 * 到本体的包覆边，保证“覆层覆盖本体”这一常识可用于范围解释。
 */
export class LayerGraph {
  readonly nodes = new Map<string, LayerNode>();
  readonly relations: LayerRelation[] = [];

  constructor(entries: Entry[]) {
    for (const entry of entries.filter((item) => item.kind === 'layer')) {
      const aliases = [...new Set(entry.aliases.map((alias) => canonical(alias)))];
      const role = entry.role ?? inferLayerRole(entry.code, aliases);
      this.nodes.set(entry.code, {
        code: entry.code, role, aliases,
        parent: entry.parent,
        covers: [...(entry.covers ?? [])],
        label: aliases[0] ?? entry.code
      });
    }
    for (const node of this.nodes.values()) {
      if (node.parent && this.nodes.has(node.parent)) {
        this.relations.push({ type: 'subordinate', from: node.code, to: node.parent, source: 'dictionary' });
      }
      for (const target of [...node.covers]) {
        if (this.nodes.has(target)) {
          this.relations.push({ type: 'covers', from: node.code, to: target, source: 'dictionary' });
        } else {
          node.covers = node.covers.filter((code) => code !== target);
        }
      }
      if (node.role === 'coating' && node.covers.length === 0) {
        for (const body of this.nodes.values()) {
          if (body.role === 'body') {
            node.covers.push(body.code);
            this.relations.push({ type: 'covers', from: node.code, to: body.code, source: 'dictionary' });
          }
        }
      }
    }
  }

  node(code: string | null | undefined): LayerNode | undefined {
    return code === null || code === undefined ? undefined : this.nodes.get(code);
  }

  label(code: string | null | undefined): string {
    if (code === null || code === undefined) {
      return '部件整体';
    }
    return this.nodes.get(code)?.label ?? code;
  }

  graphReport(): { nodes: LayerNode[]; relations: LayerRelation[] } {
    return { nodes: [...this.nodes.values()].map((node) => ({ ...node, aliases: [...node.aliases], covers: [...node.covers] })),
      relations: this.relations.map((relation) => ({ ...relation })) };
  }
}

export type ScopeCoverage = 'direct' | 'partial' | 'separate' | 'universal';

/**
 * 比较两条陈述的层范围：
 * - direct：同一层（含双方都未点名层的部件整体），可按属性直接核对；
 * - universal：整体范围的否认指向其下任意层/区域的明确处理（整体声称未经处理的反证规则）；
 * - partial：一方是部件整体、另一方点名了某层，证据只覆盖部分范围；
 * - separate：两个不同的具名层/区域（如表层与底面），互不替代。
 */
export function classifyScope(
  subjectLayer: string | null,
  evidenceLayer: string | null,
  subjectMode: Mode
): ScopeCoverage {
  if (subjectLayer === evidenceLayer) {
    return 'direct';
  }
  if (subjectLayer === null && subjectMode === 'denied') {
    return 'universal';
  }
  if (subjectLayer !== null && evidenceLayer !== null) {
    return 'separate';
  }
  return 'partial';
}

const localMarker = /(?:局部|部分|一处|两处|多处|若干|点状|零星|局域)/;

/** 读取层名结束到属性起点之间的范围限定，识别“局部”等非完整覆盖。 */
export function readExtent(source: Source, layerEnd: number, attributeStart: number): Extent {
  const window = source.value.slice(layerEnd, attributeStart);
  return localMarker.test(window) ? 'local' : 'complete';
}

export interface BoundLayer {
  code: string | null;
  span?: Span;
  /** 层名在折叠后标准文本中的半开区间，用于范围限定词窗口。 */
  start?: number;
  end?: number;
}

export function layerBefore(
  source: Source, tokens: Term[], position: number,
  inherited: BoundLayer, issues: Issue[]
): BoundLayer {
  const subject = tokens.filter((term) => term.kind === 'layer' && term.end <= position).at(-1);
  if (!subject) {
    return inherited;
  }
  if (subject.candidates.length !== 1) {
    issues.push({
      rule: 'ambiguous-term', span: source.span(subject.start, subject.end),
      detail: '同一层名存在多个已登记义项，无法确定所指层'
    });
    return { code: null };
  }
  const between = source.value.slice(subject.end, position);
  if (between.length > 16 || /[。；;\n]/.test(between)) {
    issues.push({
      rule: 'unresolved-scope', span: source.span(subject.start, subject.end),
      detail: '层名与属性之间隔得太远，无法把属性绑定到该层'
    });
    return { code: null };
  }
  return { code: subject.code, span: source.span(subject.start, subject.end), start: subject.start, end: subject.end };
}

const compositeMarker = /(复合|夹层|夹芯|拼合|粘合|粘接|双层|多层|叠层|拼贴|组合石)/g;
const compositeLabelAfter = /^(?:材质|材料|成分|结构|构造|处理)/;

/**
 * 范围无从认定的复合用语：同一段出现“复合/夹层/拼合”等构造标记，
 * 且与某个已识别属性词或属性标签相邻，但整段没有点名本体/覆层/区域。
 * 问题定位在原文复合用语的跨度上，进入待核实队列。
 */
export function compositeScopeIssues(source: Source, segment: Segment, tokens: Term[]): Issue[] {
  const text = source.value.slice(segment.start, segment.end);
  const issues: Issue[] = [];
  if (tokens.some((term) => term.kind === 'layer')) {
    return issues;
  }
  compositeMarker.lastIndex = 0;
  for (const match of text.matchAll(compositeMarker)) {
    const markerStart = segment.start + match.index!;
    const markerEnd = markerStart + match[0].length;
    let lo = markerStart;
    let hi = markerEnd;
    const adjacent = tokens.filter((term) => term.kind !== 'part' && term.kind !== 'layer').find((term) => {
      const gapBefore = markerStart - term.end;
      const gapAfter = term.start - markerEnd;
      return (term.end <= markerStart && gapBefore >= 0 && gapBefore <= 3) ||
        (term.start >= markerEnd && gapAfter >= 0 && gapAfter <= 6);
    });
    if (adjacent) {
      lo = Math.min(lo, adjacent.start);
      hi = Math.max(hi, adjacent.end);
    } else {
      const after = source.value.slice(markerEnd, markerEnd + 6);
      if (!compositeLabelAfter.test(after)) {
        continue;
      }
      const label = compositeLabelAfter.exec(after)!;
      hi = markerEnd + label[0].length;
    }
    issues.push({
      rule: 'unresolved-scope', span: source.span(lo, hi),
      detail: '复合用语没有交代材料属于本体、覆层还是具名区域，实际比较范围无法认定'
    });
  }
  return issues;
}

const blanketPattern = new RegExp(
  '((?:未经任何|未经|未经过|没有任何|没有|无任何|无|不含|并无|未做|未作|未))' +
  '\\s*(?:任何|所有|全部|一切)?\\s*(处理|优化|处理方式|优化处理)', 'g'
);

export interface BlanketMention {
  start: number;
  end: number;
  objectStart: number;
  objectEnd: number;
  cueStart: number;
  cueEnd: number;
}

/** 识别“未经处理/无优化”这类覆盖全部处理方式的整体否认。 */
export function readBlanket(source: Source, segment: Segment, tokens: Term[]): BlanketMention[] {
  const text = source.value.slice(segment.start, segment.end);
  const found: BlanketMention[] = [];
  blanketPattern.lastIndex = 0;
  for (const match of text.matchAll(blanketPattern)) {
    const start = segment.start + match.index!;
    const cueStart = start;
    const cueEnd = start + match[1].length;
    const objectOffset = match[0].indexOf(match[2]);
    const objectStart = start + objectOffset;
    const objectEnd = objectStart + match[2].length;
    const overlapsTreatmentTerm = tokens.some((term) => term.kind === 'treatment' &&
      term.start < objectEnd && objectStart < term.end);
    if (overlapsTreatmentTerm) {
      continue;
    }
    found.push({ start, end: start + match[0].length, objectStart, objectEnd, cueStart, cueEnd });
  }
  return found;
}
