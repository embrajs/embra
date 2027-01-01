import type { Scope } from "embra";
import { getGlobalBucket } from "../base/global";
import type { AttrValue, StyleValue, View } from "./types";

/** @internal */
export function isNode(value: unknown): value is Node {
  return typeof (value as Node)?.nodeType === "number";
}

/**
 * Returns `true` if `value` is a {@link View} (`{ el: Node, dispose(): void }`).
 *
 * @category Views & Control Flow
 */
export function isView(value: unknown): value is View<Node> {
  return isNode((value as View)?.el) && typeof (value as View).dispose === "function";
}

/** @internal */
export function toNodes(node: Node): ChildNode[] {
  return node.nodeType === 11 /* DOCUMENT_FRAGMENT_NODE */
    ? ([...node.childNodes] as ChildNode[])
    : [node as ChildNode];
}

/** @internal */
export function removeNodes(nodes: ChildNode | ChildNode[] | null): void {
  if (Array.isArray(nodes)) {
    for (const node of nodes) {
      node.remove();
    }
  } else if (nodes && nodes.nodeType !== 11 /* DOCUMENT_FRAGMENT_NODE */) {
    nodes.remove();
  }
}

/** @internal */
export function appendStatic(node: Element, child: any, single?: boolean): void {
  if (typeof child === "object") {
    node.appendChild(child);
  } else if (single && child !== "") {
    node.textContent = child;
  } else {
    node.append(child);
  }
}

/** @internal */
export function setStyle(style: CSSStyleDeclaration, prop: string, value: StyleValue): void {
  const v = value ?? "";
  if (prop[0] === "-") {
    style.setProperty(prop, v);
  } else {
    (style as any)[prop] = v;
  }
}

/** @internal */
export function dev_assertAttr(name: string, value: AttrValue): void {
  if (typeof value === "boolean" && name.startsWith("aria-")) {
    throw new TypeError(
      `Received boolean ${String(value)} for "${name}". ARIA attributes require string values ("true" / "false"), not booleans.`,
    );
  }
}

/** @internal */
export function setAttr(el: Element, attr: string, value: AttrValue): void {
  if (__DEV__) {
    dev_assertAttr(attr, value);
  }
  if (value == null || value === false) {
    el.removeAttribute(attr);
  } else {
    el.setAttribute(attr, value === true ? "" : (value as string));
  }
}

/** @internal */
export type DevScopeDom =
  | { readonly kind: "el"; readonly el: Node }
  | { readonly kind: "nodes"; readonly nodes: readonly ChildNode[] }
  | { readonly kind: "anchor"; readonly anchor: Comment; getNodes(): readonly ChildNode[] };

/** @internal */
export interface DevBindingMeta {
  readonly kind: "text" | "prop" | "attr" | "style" | "class" | "value" | "checked";
  readonly node: Node;
  readonly key?: string;
}

/** @internal */
export interface DevState {
  dev_dynamicFrags: WeakSet<Node>;
  dev_adoptedDynamicFrags: WeakMap<Node, Scope>;
  dev_dynamicAnchors: WeakSet<Node>;
  dev_scopeIds: WeakMap<Scope, number>;
  dev_sealedScopes: WeakSet<Scope>;
  dev_scopeDom: WeakMap<object, DevScopeDom>;
  dev_nodeScopes: WeakMap<Node, object[]>;
  dev_bindings: WeakMap<object, DevBindingMeta>;
  dev_nextScopeId: number;
  dev_minScopeId: number;
}

/** @internal */
export function dev_getState(): DevState {
  return (getGlobalBucket().__dev_dom ??= {
    dev_dynamicFrags: new WeakSet(),
    dev_adoptedDynamicFrags: new WeakMap(),
    dev_dynamicAnchors: new WeakSet(),
    dev_scopeIds: new WeakMap(),
    dev_sealedScopes: new WeakSet(),
    dev_scopeDom: new WeakMap(),
    dev_nodeScopes: new WeakMap(),
    dev_bindings: new WeakMap(),
    dev_nextScopeId: 1,
    dev_minScopeId: 0,
  }) as DevState;
}

/** @internal */
export const dev_state: DevState = /* @__PURE__ */ dev_getState();

/** @internal */
export function dev_linkNodeScope(node: Node, scope: object): void {
  const list = dev_state.dev_nodeScopes.get(node);
  if (list) {
    list.push(scope);
  } else {
    dev_state.dev_nodeScopes.set(node, [scope]);
  }
}

/** @internal */
export function dev_linkBranchDom(scope: object, nodes: ChildNode | ChildNode[] | null): void {
  if (!nodes) return;
  if (Array.isArray(nodes)) {
    dev_state.dev_scopeDom.set(scope, { kind: "nodes", nodes });
    for (const n of nodes) dev_linkNodeScope(n, scope);
  } else {
    const existing = nodes.nodeType === 11 ? dev_state.dev_scopeDom.get(nodes) : undefined;
    if (existing) {
      dev_state.dev_scopeDom.set(scope, existing);
      if (existing.kind === "anchor") {
        dev_linkNodeScope(existing.anchor, scope);
      } else {
        for (const n of (existing as { readonly nodes: readonly ChildNode[] }).nodes) {
          dev_linkNodeScope(n, scope);
        }
      }
    } else {
      dev_state.dev_scopeDom.set(scope, { kind: "el", el: nodes });
      dev_linkNodeScope(nodes, scope);
    }
  }
}

/** @internal */
export function dev_assertTextOnly(node: Node): void {
  if (node.nodeType === 1 && (node.childNodes.length > 1 || (node.firstChild && node.firstChild.nodeType !== 3))) {
    throw new Error("bindText() would overwrite non-text or multiple child nodes.");
  }
}

/** @internal */
export function dev_assertFragmentOwner(node: Node, scope: Scope): void {
  if (dev_state.dev_dynamicFrags.has(node) && dev_state.dev_adoptedDynamicFrags.get(node) !== scope) {
    throw new Error(
      "Received a raw control-flow DocumentFragment without its View in this scope. Adopt it here with s.h(child).",
    );
  }
}

/** @internal */
export function dev_watchFragNodes(frag: Node): () => void {
  const nodes = toNodes(frag);
  return () => {
    if (nodes.some((n) => n.parentNode && n.parentNode !== frag)) {
      throw new Error(
        "View<DocumentFragment> did not remove its mounted DOM nodes in dispose(). Use view() for automatic cleanup, or remove inserted nodes in dispose().",
      );
    }
  };
}
