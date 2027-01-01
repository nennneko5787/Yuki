import type { SearchPlan } from "@/lib/types";

import { SparklesIcon } from "./icons";

export default function PlanCard({ plan }: { plan: SearchPlan }) {
  return (
    <section className="rounded-2xl border border-white/[0.08] bg-white/[0.03] p-4 backdrop-blur sm:p-5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-gradient-to-r from-sky-500/20 via-violet-500/20 to-pink-500/20 px-2.5 py-1 text-[11px] font-bold text-sky-100 ring-1 ring-inset ring-violet-400/30">
          <SparklesIcon className="h-3.5 w-3.5 text-pink-200" />
          ローカルAIで意味検索
        </span>
        <span className="truncate text-[11px] text-slate-500">モデル: {plan.engine}</span>
      </div>
      <p className="mt-3 text-sm leading-relaxed text-slate-200">{plan.summary}</p>
      {plan.keywords.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          <span className="mr-0.5 text-[11px] font-medium text-slate-500">注目した要素</span>
          {plan.keywords.map((keyword) => (
            <span
              key={keyword}
              className="rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-0.5 text-[11px] text-slate-300"
            >
              {keyword}
            </span>
          ))}
        </div>
      )}
      {plan.expansions.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          <span className="mr-0.5 text-[11px] font-medium text-slate-500">関連タグ</span>
          {plan.expansions.slice(0, 12).map((expansion) => (
            <span
              key={expansion}
              className={`rounded-full border border-sky-400/15 bg-sky-500/[0.07] px-2.5 py-0.5 text-[11px] text-sky-100/90 ${
                /^[a-z0-9_]+$/.test(expansion) ? "font-mono text-[10px]" : ""
              }`}
            >
              {expansion}
            </span>
          ))}
          {plan.expansions.length > 12 && (
            <span className="text-[11px] text-slate-500">
              +{plan.expansions.length - 12}
            </span>
          )}
        </div>
      )}
    </section>
  );
}
