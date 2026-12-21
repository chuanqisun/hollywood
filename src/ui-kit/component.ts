import { noChange, type TemplateResult } from "lit-html";
import { Directive, directive } from "lit-html/directive.js";

class ComponentDirective extends Directive {
  private prevFactory: unknown;
  private prevDeps: unknown[] | null | undefined;
  private latestProps: Record<string, unknown> = {};
  private propsProxy: Record<string, unknown> | undefined;

  render(factory: (params: unknown) => TemplateResult, params: Record<string, unknown> | undefined): TemplateResult | typeof noChange {
    for (const k of Object.keys(this.latestProps)) delete this.latestProps[k];

    const factoryChanged = this.prevFactory !== factory;
    if (factoryChanged) {
      this.latestProps = {};
      this.propsProxy = undefined;
    }

    let deps: unknown[] | null = null;
    if (params) {
      deps = [];
      for (const [k, v] of Object.entries(params)) {
        this.latestProps[k] = v;
        if (typeof v !== "function") deps.push(k, v);
      }
    }

    if (!factoryChanged && sameDeps(this.prevDeps, deps)) return noChange;

    this.prevFactory = factory;
    this.prevDeps = deps;
    if (params && !this.propsProxy) {
      this.propsProxy = new Proxy(this.latestProps, {
        get: (target, prop) => {
          const val = Reflect.get(target, prop);
          if (typeof val !== "function") return val;
          return (...args: unknown[]) => {
            const fn = Reflect.get(target, prop);
            return typeof fn === "function" ? fn.apply(target, args) : undefined;
          };
        },
      });
    }

    return factory(params ? this.propsProxy : undefined);
  }
}

const renderComponent = directive(ComponentDirective);

export function component<TArgs extends [] | [props: object] | [props?: object]>(
  factory: (...args: TArgs) => TemplateResult,
): (...args: TArgs) => TemplateResult {
  return ((params?: Record<string, unknown>) => renderComponent(factory as (params: unknown) => TemplateResult, params)) as unknown as (
    ...args: TArgs
  ) => TemplateResult;
}

function sameDeps(a: unknown[] | null | undefined, b: unknown[] | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return a.every((d, i) => Object.is(d, b[i]));
}
