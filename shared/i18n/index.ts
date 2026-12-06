import { zhCN } from "./zh-CN";

export { zhCN };

export type LocaleMessages = typeof zhCN;

type NestedPaths<T, Prefix extends string = ""> = {
  [K in keyof T & string]: T[K] extends string
    ? `${Prefix}${K}`
    : T[K] extends Record<string, unknown>
      ? NestedPaths<T[K], `${Prefix}${K}.`>
      : never;
}[keyof T & string];

export type MessageKey = NestedPaths<LocaleMessages>;
export type MessageParams = Record<string, string | number>;

function resolveMessage(dict: Record<string, unknown>, key: string): string {
  let current: unknown = dict;
  for (const part of key.split(".")) {
    if (current && typeof current === "object" && part in current) {
      current = (current as Record<string, unknown>)[part];
    } else {
      return key;
    }
  }
  return typeof current === "string" ? current : key;
}

export function formatMessage(template: string, params?: MessageParams): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    name in params ? String(params[name]) : match,
  );
}

export function t(key: MessageKey, params?: MessageParams): string {
  return formatMessage(resolveMessage(zhCN, key), params);
}
