import { createElement, Fragment, type ReactNode } from "react";

/** A translated text with its `{names}` filled with elements. One without a value stays as it is. */
export function fillNodes(template: string, values: Record<string, ReactNode>): ReactNode {
  return template.split(/(\{\w+\})/).map((part, i) => {
    const name = /^\{(\w+)\}$/.exec(part)?.[1];
    return createElement(Fragment, { key: i }, name !== undefined && name in values ? values[name] : part);
  });
}
