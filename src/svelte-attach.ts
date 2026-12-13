/**
 * vlist/svelte/attach — a Svelte 5 attachment, feature-first (#573).
 * Requires Svelte 5.32+ (`svelte/attachments`'s `fromAction`).
 *
 *   <div {@attach vlistAttachment(() => ({ config: { items, item }, plugins: [grid({ columns: 4 })] }))} />
 *
 * Kept as its own entry so `vlist/svelte` carries no import of
 * `svelte/attachments` and Svelte 4 apps that use `use:vlist` never fail
 * module resolution. Features are passed explicitly, and the core comes from
 * the root entry, never a copy of its own.
 */
import { fromAction } from "svelte/attachments";
import type { Attachment } from "svelte/attachments";
import { vlist, onVListEvent } from "./svelte";
import type { VListActionConfig, VListActionOptions, VListActionReturn } from "./svelte";
import type { VListItem, VListPlugin } from "./index";

export type { VListActionConfig, VListActionOptions };
export { onVListEvent };

/**
 * A vlist on the node as a Svelte 5 attachment:
 * `{@attach vlistAttachment(() => ({ config, plugins }))}`.
 *
 * Pass a getter returning the options so reactive `config.items` changes call
 * `setItems` in place without tearing down and rebuilding the list.
 */
export function vlistAttachment<
  T extends VListItem = VListItem,
  const P extends readonly VListPlugin<T, any>[] = VListPlugin<T>[],
>(
  getOptions: () => VListActionOptions<T, P>,
): Attachment<HTMLElement> {
  return fromAction(
    vlist as (node: HTMLElement, options: VListActionOptions<T, P>) => VListActionReturn<T, P>,
    getOptions,
  );
}
