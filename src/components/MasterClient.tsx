"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";

import { MODEL_PROFILES } from "@/lib/models";
import type {
  MasterJobInfo,
  MasterStateResponse,
  MasterWorkerInfo,
} from "@/lib/types";

const TOKEN_STORAGE_KEY = "yuki-master-token";

function formatTime(value?: string | null): string {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("ja-JP", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function statusStyle(status: string): string {
  switch (status) {
    case "online":
      return "bg-emerald-500/15 text-emerald-200 border-emerald-400/30";
    case "offline":
      return "bg-slate-500/15 text-slate-300 border-slate-500/30";
    case "done":
      return "bg-emerald-500/15 text-emerald-200 border-emerald-400/30";
    case "running":
      return "bg-sky-500/15 text-sky-200 border-sky-400/30";
    case "queued":
      return "bg-amber-500/15 text-amber-200 border-amber-400/30";
    case "error":
      return "bg-rose-500/15 text-rose-200 border-rose-400/30";
    default:
      return "bg-slate-500/15 text-slate-300 border-slate-500/30";
  }
}

function Badge({ value }: { value: string }) {
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-bold ${statusStyle(value)}`}
    >
      {value}
    </span>
  );
}

function summarizeJob(job: MasterJobInfo): string {
  if (job.error) return job.error;
  if (job.status === "running") return "実行中…";
  if (job.status === "queued") return "ワーカーの受付待ち";
  const result =
    job.result && typeof job.result === "object"
      ? (job.result as Record<string, unknown>)
      : null;
  if (!result) return "-";
  const summary =
    result.summary && typeof result.summary === "object"
      ? (result.summary as Record<string, unknown>)
      : null;
  if (summary) {
    const parts = [
      `処理 ${Number(summary.processed ?? 0)}`,
      `新規 ${Number(summary.new ?? 0)}`,
      `失敗 ${Number(summary.failed ?? 0)}`,
    ];
    const serverResult =
      result.serverResult && typeof result.serverResult === "object"
        ? (result.serverResult as Record<string, unknown>)
        : null;
    if (serverResult) {
      parts.push(`サーバー登録 ${Number(serverResult.inserted ?? 0)}`);
      parts.push(`重複 ${Number(serverResult.duplicates ?? 0)}`);
    }
    return parts.join(" / ");
  }
  return JSON.stringify(result).slice(0, 200);
}

function WorkersTable({ workers }: { workers: MasterWorkerInfo[] }) {
  if (workers.length === 0) {
    return (
      <p className="rounded-xl border border-white/10 bg-white/[0.02] p-4 text-sm text-slate-400">
        登録されているワーカーがありません。ワーカーGUIの「マスターサーバーに登録してジョブを受け取る」を有効にして設定を保存してください。
      </p>
    );
  }
  return (
    <div className="overflow-x-auto rounded-xl border border-white/10">
      <table className="w-full min-w-[760px] text-left text-xs">
        <thead className="bg-white/[0.04] text-slate-400">
          <tr>
            <th className="px-3 py-2">状態</th>
            <th className="px-3 py-2">ワーカー</th>
            <th className="px-3 py-2">対応ジョブ</th>
            <th className="px-3 py-2">対応モデル</th>
            <th className="px-3 py-2">最終応答</th>
            <th className="px-3 py-2">情報</th>
          </tr>
        </thead>
        <tbody>
          {workers.map((worker) => (
            <tr key={worker.id} className="border-t border-white/[0.06]">
              <td className="px-3 py-2 align-top">
                <Badge value={worker.status} />
              </td>
              <td className="px-3 py-2 align-top">
                <div className="font-semibold text-slate-100">{worker.name || "(no name)"}</div>
                <div className="font-mono text-[10px] text-slate-500">{worker.id}</div>
              </td>
              <td className="px-3 py-2 align-top text-slate-300">
                {worker.capabilities.length > 0 ? worker.capabilities.join(", ") : "なし"}
              </td>
              <td className="px-3 py-2 align-top text-slate-300">
                {worker.profiles.length > 0 ? worker.profiles.join(", ") : "なし"}
              </td>
              <td className="px-3 py-2 align-top text-slate-400">
                {formatTime(worker.lastSeenAt)}
              </td>
              <td className="px-3 py-2 align-top text-[10px] text-slate-400">
                {typeof worker.info.hostname === "string" ? worker.info.hostname : ""}
                {worker.info.pixivLoggedIn === true ? " / Pixivログイン中" : ""}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function JobsTable({
  jobs,
  onCancel,
}: {
  jobs: MasterJobInfo[];
  onCancel: (id: string) => void;
}) {
  if (jobs.length === 0) {
    return (
      <p className="rounded-xl border border-white/10 bg-white/[0.02] p-4 text-sm text-slate-400">
        まだクロールジョブはありません。
      </p>
    );
  }
  return (
    <div className="overflow-x-auto rounded-xl border border-white/10">
      <table className="w-full min-w-[760px] text-left text-xs">
        <thead className="bg-white/[0.04] text-slate-400">
          <tr>
            <th className="px-3 py-2">状態</th>
            <th className="px-3 py-2">ジョブ</th>
            <th className="px-3 py-2">ワーカー</th>
            <th className="px-3 py-2">指示内容</th>
            <th className="px-3 py-2">作成</th>
            <th className="px-3 py-2">結果</th>
            <th className="px-3 py-2">操作</th>
          </tr>
        </thead>
        <tbody>
          {jobs.map((job) => {
            const payload = job.payload || {};
            const targets = Array.isArray(payload.targets)
              ? payload.targets.join(", ")
              : String(payload.targets ?? "");
            return (
              <tr key={job.id} className="border-t border-white/[0.06]">
                <td className="px-3 py-2 align-top">
                  <Badge value={job.status} />
                </td>
                <td className="px-3 py-2 align-top font-mono text-[10px] text-slate-500">
                  {job.id.slice(0, 8)}
                </td>
                <td className="px-3 py-2 align-top text-slate-300">
                  {job.workerId || (job.targetWorkerId ? `指定: ${job.targetWorkerId}` : "自動")}
                </td>
                <td className="max-w-[240px] px-3 py-2 align-top text-slate-300">
                  <div className="truncate" title={targets}>{targets}</div>
                  <div className="text-[10px] text-slate-500">
                    {String(payload.mode ?? "safe")} / {String(payload.order ?? "date_d")} /{" "}
                    {String(payload.modelProfile ?? "fast")} / p{String(payload.pages ?? 1)}
                    {payload.dryRun === true ? " / dry-run" : ""}
                  </div>
                </td>
                <td className="px-3 py-2 align-top text-slate-400">
                  {formatTime(job.createdAt)}
                </td>
                <td className="max-w-[260px] px-3 py-2 align-top text-slate-300">
                  <span className="line-clamp-3 break-words">{summarizeJob(job)}</span>
                </td>
                <td className="px-3 py-2 align-top">
                  {job.status === "queued" ? (
                    <button
                      type="button"
                      onClick={() => onCancel(job.id)}
                      className="rounded-lg border border-rose-400/30 bg-rose-500/10 px-2 py-1 text-[10px] text-rose-200 hover:bg-rose-500/20"
                    >
                      キャンセル
                    </button>
                  ) : (
                    <span className="text-slate-600">-</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export default function MasterClient() {
  const [token, setToken] = useState("");
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [state, setState] = useState<MasterStateResponse | null>(null);

  const [targets, setTargets] = useState("猫耳\n夕暮れ");
  const [pages, setPages] = useState(1);
  const [order, setOrder] = useState("date_d");
  const [mode, setMode] = useState("safe");
  const [modelProfile, setModelProfile] = useState("fast");
  const [maxNew, setMaxNew] = useState(60);
  const [targetWorkerId, setTargetWorkerId] = useState("");

  const authHeaders = useCallback(
    (value: string) => ({
      Authorization: `Bearer ${value}`,
      "Content-Type": "application/json",
    }),
    [],
  );

  const refreshStateFor = useCallback(
    async (value: string) => {
      const activeToken = value.trim();
      if (!activeToken) return;
      try {
        const response = await fetch("/api/master/state", {
          headers: authHeaders(activeToken),
          cache: "no-store",
        });
        if (!response.ok) {
          const body = (await response.json().catch(() => null)) as { error?: string } | null;
          throw new Error(body?.error || `HTTP ${response.status}`);
        }
        const data = (await response.json()) as MasterStateResponse;
        setState(data);
        setConnected(true);
        setError(null);
      } catch (err) {
        setConnected(false);
        setState(null);
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [authHeaders],
  );

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(TOKEN_STORAGE_KEY);
      if (saved) {
        setToken(saved);
        void refreshStateFor(saved);
      }
    } catch {
      // ignore localStorage errors
    }
  }, [refreshStateFor]);

  useEffect(() => {
    if (!token || !connected) return;
    const timer = window.setInterval(() => {
      void refreshStateFor(token);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [token, connected, refreshStateFor]);

  const onlineWorkers = useMemo(
    () => (state?.workers ?? []).filter((worker) => worker.status === "online"),
    [state],
  );

  const handleConnect = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = token.trim();
    if (!trimmed) {
      setError("WORKER_TOKEN を入力してください");
      return;
    }
    try {
      window.localStorage.setItem(TOKEN_STORAGE_KEY, trimmed);
    } catch {
      // ignore
    }
    await refreshStateFor(trimmed);
  };

  const handleEnqueue = async (event: FormEvent) => {
    event.preventDefault();
    if (!connected || !token.trim()) {
      setError("先に WORKER_TOKEN で接続してください");
      return;
    }
    setMessage(null);
    setError(null);
    try {
      const response = await fetch("/api/master/jobs", {
        method: "POST",
        headers: authHeaders(token.trim()),
        body: JSON.stringify({
          type: "crawl",
          workerId: targetWorkerId || undefined,
          payload: {
            targets: targets
              .split(/\r?\n/)
              .map((line) => line.trim())
              .filter((line) => line && !line.startsWith("#")),
            pages: Number(pages),
            order,
            mode,
            modelProfile,
            maxNew: Number(maxNew),
            sendServer: true,
          },
        }),
      });
      const body = (await response.json().catch(() => null)) as { error?: string } | null;
      if (!response.ok) throw new Error(body?.error || `HTTP ${response.status}`);
      setMessage("クロールジョブを登録しました。ワーカーが受付次第実行します。");
      await refreshStateFor(token);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCancel = async (jobId: string) => {
    try {
      const response = await fetch(`/api/master/jobs/${jobId}`, {
        method: "POST",
        headers: authHeaders(token.trim()),
      });
      const body = (await response.json().catch(() => null)) as { error?: string } | null;
      if (!response.ok) throw new Error(body?.error || `HTTP ${response.status}`);
      await refreshStateFor(token);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <main className="min-h-screen px-4 py-8 text-slate-100 sm:px-8">
      <div className="mx-auto max-w-6xl space-y-6">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-black tracking-tight">Yuki Master Console</h1>
            <p className="mt-1 text-xs text-slate-400">
              登録ワーカーの管理と、マスターサーバーからのクロール指示・分散検索埋め込みの状態確認
            </p>
          </div>
          <a
            href="/"
            className="rounded-xl border border-white/10 bg-white/[0.04] px-3 py-2 text-xs text-slate-200 hover:bg-white/[0.08]"
          >
            ← 検索画面へ
          </a>
        </header>

        <section className="rounded-2xl border border-white/10 bg-white/[0.03] p-5">
          <h2 className="text-sm font-bold text-slate-200">マスター認証</h2>
          <p className="mt-1 text-[11px] text-slate-400">
            サーバーの <code className="rounded bg-black/30 px-1">.env.local</code> の
            <code className="rounded bg-black/30 px-1"> WORKER_TOKEN</code> を入力します。
          </p>
          <form onSubmit={handleConnect} className="mt-3 flex flex-wrap gap-2">
            <input
              type="password"
              value={token}
              onChange={(event) => setToken(event.target.value)}
              placeholder="WORKER_TOKEN"
              autoComplete="off"
              className="min-w-[240px] flex-1 rounded-xl border border-white/10 bg-black/30 px-3 py-2 font-mono text-xs text-slate-100 outline-none focus:border-violet-400"
            />
            <button
              type="submit"
              className="rounded-xl bg-gradient-to-r from-sky-500 via-violet-500 to-pink-500 px-4 py-2 text-xs font-bold text-white"
            >
              接続
            </button>
            {connected ? (
              <span className="self-center rounded-full border border-emerald-400/30 bg-emerald-500/15 px-2 py-1 text-[10px] font-bold text-emerald-200">
                接続中
              </span>
            ) : null}
          </form>
          {error ? <p className="mt-2 text-xs text-rose-300">{error}</p> : null}
          {message ? <p className="mt-2 text-xs text-emerald-300">{message}</p> : null}
        </section>

        {state ? (
          <>
            <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-4">
                <div className="text-[10px] text-slate-400">オンラインワーカー</div>
                <div className="mt-1 text-2xl font-black">
                  {onlineWorkers.length}
                  <span className="text-sm font-normal text-slate-500"> / {state.workers.length}</span>
                </div>
              </div>
              <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-4">
                <div className="text-[10px] text-slate-400">検索埋め込みモード</div>
                <div className="mt-1 text-2xl font-black">{state.embed.mode}</div>
                <div className="text-[10px] text-slate-500">
                  タイムアウト {state.embed.timeoutMs > 0 ? `${state.embed.timeoutMs}ms` : "プロファイル別"}
                </div>
              </div>
              {(["fast", "balanced", "quality"] as const).map((profileId) => (
                <div
                  key={profileId}
                  className="rounded-2xl border border-white/10 bg-white/[0.03] p-4"
                >
                  <div className="text-[10px] text-slate-400">{profileId} 対応ワーカー</div>
                  <div className="mt-1 text-2xl font-black">
                    {state.embed.eligibleWorkers[profileId] ?? 0}
                  </div>
                </div>
              ))}
            </section>

            <section className="space-y-2">
              <h2 className="text-sm font-bold text-slate-200">登録ワーカー</h2>
              <WorkersTable workers={state.workers} />
            </section>

            <section className="rounded-2xl border border-white/10 bg-white/[0.03] p-5">
              <h2 className="text-sm font-bold text-slate-200">クロール指示を送る</h2>
              <p className="mt-1 text-[11px] text-slate-400">
                指示は登録ワーカーにキューされ、空いているワーカーが引き取って実行します。
                R-18を含む設定（all / r18）と人気順は、実行ワーカー側に有効なPixivログインが必要です。
              </p>
              <form onSubmit={handleEnqueue} className="mt-4 space-y-4">
                <div>
                  <label className="text-[11px] text-slate-400">検索ワード（1行1ワード・最大30）</label>
                  <textarea
                    value={targets}
                    onChange={(event) => setTargets(event.target.value)}
                    rows={4}
                    className="mt-1 w-full rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-sm text-slate-100 outline-none focus:border-violet-400"
                  />
                </div>
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                  <label className="text-[11px] text-slate-400">
                    ページ数
                    <input
                      type="number"
                      min={1}
                      max={10}
                      value={pages}
                      onChange={(event) => setPages(Number(event.target.value) || 1)}
                      className="mt-1 w-full rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-xs text-slate-100"
                    />
                  </label>
                  <label className="text-[11px] text-slate-400">
                    1ワード上限
                    <input
                      type="number"
                      min={0}
                      max={2000}
                      value={maxNew}
                      onChange={(event) => setMaxNew(Number(event.target.value) || 0)}
                      className="mt-1 w-full rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-xs text-slate-100"
                    />
                  </label>
                  <label className="text-[11px] text-slate-400">
                    検索順
                    <select
                      value={order}
                      onChange={(event) => setOrder(event.target.value)}
                      className="mt-1 w-full rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-xs text-slate-100"
                    >
                      <option value="date_d">新着順（date_d）</option>
                      <option value="popular_d">人気順（popular_d）</option>
                    </select>
                  </label>
                  <label className="text-[11px] text-slate-400">
                    安全設定
                    <select
                      value={mode}
                      onChange={(event) => setMode(event.target.value)}
                      className="mt-1 w-full rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-xs text-slate-100"
                    >
                      <option value="safe">全年齢のみ（safe）</option>
                      <option value="all">R-18を含む（all）</option>
                      <option value="r18">R-18のみ（r18）</option>
                    </select>
                  </label>
                  <label className="text-[11px] text-slate-400">
                    埋め込みモデル
                    <select
                      value={modelProfile}
                      onChange={(event) => setModelProfile(event.target.value)}
                      className="mt-1 w-full rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-xs text-slate-100"
                    >
                      {MODEL_PROFILES.map((profile) => (
                        <option key={profile.id} value={profile.id}>
                          {profile.id}（×{profile.scoreMultiplier.toFixed(2)}）
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <div className="flex flex-wrap items-end gap-3">
                  <label className="text-[11px] text-slate-400">
                    実行ワーカー
                    <select
                      value={targetWorkerId}
                      onChange={(event) => setTargetWorkerId(event.target.value)}
                      className="mt-1 min-w-[220px] rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-xs text-slate-100"
                    >
                      <option value="">自動（空いているワーカー）</option>
                      {state.workers.map((worker) => (
                        <option key={worker.id} value={worker.id}>
                          {worker.name || worker.id}（{worker.status}）
                        </option>
                      ))}
                    </select>
                  </label>
                  <button
                    type="submit"
                    className="rounded-xl bg-gradient-to-r from-sky-500 via-violet-500 to-pink-500 px-4 py-2 text-xs font-bold text-white"
                  >
                    クロール指示を送信
                  </button>
                </div>
              </form>
            </section>

            <section className="space-y-2">
              <h2 className="text-sm font-bold text-slate-200">ジョブ一覧（直近60件・埋め込みジョブは非表示）</h2>
              <JobsTable jobs={state.jobs} onCancel={handleCancel} />
            </section>
          </>
        ) : (
          <section className="rounded-2xl border border-white/10 bg-white/[0.03] p-5 text-xs text-slate-400">
            WORKER_TOKEN で接続すると、登録ワーカーとジョブの状態が表示されます。
          </section>
        )}
      </div>
    </main>
  );
}
