import type { Feature } from '../text/lexicon.js';
import type { Span } from '../text/source.js';

export type Mode = 'asserted' | 'denied' | 'uncertain' | 'quoted' | 'alternatives';
export type DocumentKind = 'listing' | 'certificate';
export type Range = Readonly<{ min: number | null; max: number | null; minClosed: boolean; maxClosed: boolean }>;

/**
 * 层/区域角色：
 * - body：本体（芯材、基体），部件的主体材质所在；
 * - coating：覆层（表层、涂层），包覆在本体之外的层；
 * - region：具名区域（底面、顶面等），部件上的局部位置。
 */
export type LayerRole = 'body' | 'coating' | 'region';

/** 陈述在其层/区域内的覆盖程度：complete 为整个所指范围，local 为局部（如“局部注胶”）。 */
export type Extent = 'complete' | 'local';

export interface Claim {
  id: string;
  part: string | null;
  /** 同一部件内的本体/覆层/具名区域编号；null 表示陈述直接指向部件整体、未点名层。 */
  layer: string | null;
  /** 层名在原文中的坐标（如“表层”“底面”）。 */
  layerSpan?: Span;
  /** 层名之后的范围限定词，默认完整覆盖该层/区域。 */
  extent?: Extent;
  /** “未经处理/无优化”之类覆盖全部处理方式的整体否认。 */
  blanket?: boolean;
  feature: Feature;
  mode: Mode;
  values: string[];
  range?: Range;
  unit?: 'mg' | 'um';
  span: Span;
  clause: Span;
  scope?: Span;
  cue?: Span;
}

export type IssueRule = 'unclosed-quote' | 'ambiguous-term' | 'unsupported-reading' |
  'unbound-part' | 'invalid-quantity' | 'incompatible-alternatives' | 'empty-extraction' |
  'unresolved-scope';

export interface Issue {
  rule: IssueRule;
  span?: Span;
  detail: string;
}

/** 原文中读到的一次层/区域点名。 */
export interface LayerMention {
  code: string;
  role: LayerRole;
  span: Span;
  extent: Extent;
}

/** 层之间保存下来的关系：covers 为包覆，subordinate 为从属。 */
export interface LayerRelation {
  type: 'covers' | 'subordinate';
  from: string;
  to: string;
  source: 'dictionary' | 'text';
  span?: Span;
}

export interface Extraction {
  kind: DocumentKind;
  lexiconRevision: string;
  claims: Claim[];
  issues: Issue[];
  layerMentions: LayerMention[];
  layerRelations: LayerRelation[];
}

export interface Quantity {
  feature: 'mass' | 'size';
  range: Range;
  unit: 'mg' | 'um';
  start: number;
  end: number;
}
