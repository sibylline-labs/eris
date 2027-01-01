/**
 * The asks service's de-dup identity, for the two doubles that stand in for it (`FakeAsks` and the
 * loopback asks API). Written from the service's behaviour, not from eris's client.
 *
 * `blocking` and `door` stay outside it: each double applies them as the join's strength rule, so a
 * stronger open ask absorbs a weaker repeat. `asker`, `session` and `context_links` stay outside so
 * separate sessions asking for the same decision still join.
 */

export interface AskIdentity {
  readonly binds: { readonly issue: string; readonly repo?: string; readonly pr?: number; readonly head_sha?: string };
  /** Already normalised: each double brings its own. */
  readonly question: string;
  readonly free_text: boolean;
  readonly options: ReadonlyArray<{ readonly id: string; readonly label: string }>;
  readonly recommend: string | null;
  readonly timeout_hours: number | null;
  readonly sign_url?: string | undefined;
}

export function clusterKey(a: AskIdentity): string {
  return JSON.stringify([
    a.binds.issue,
    a.binds.repo ?? null,
    a.binds.pr ?? null,
    a.binds.head_sha ?? null,
    a.question,
    a.free_text,
    a.options.map((o) => [o.id, o.label] as const).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)),
    a.recommend,
    a.timeout_hours,
    a.sign_url ?? null,
  ]);
}

/** A stored record keeps `timeout_at`, not the hours it was created with. */
export function timeoutHoursOf(record: { readonly created_at: string; readonly timeout_at?: string | null | undefined }): number | null {
  return typeof record.timeout_at === "string" ? (Date.parse(record.timeout_at) - Date.parse(record.created_at)) / 3_600_000 : null;
}
