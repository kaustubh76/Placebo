import { verdictColor, verdictSentence, verdictShort } from "../../format";

/** A verdict pressed in ink: the dossier's stamp at exhibit size (home plates, cards). Static — the
 *  dossier's own stamp keeps its arrival animation. Lives inside `.paper`, where the verdict colours
 *  resolve to their paper inks. */
export function InkStamp({ code, sub, size = "md" }: { code: string; sub?: string; size?: "sm" | "md" }) {
  return (
    <div
      className={`ink-stamp ${size}`}
      style={{ ["--vcolor" as string]: verdictColor(code) }}
      role="img"
      aria-label={`Verdict: ${verdictSentence(code)}`}
    >
      <div className="ink-stamp-inner">
        <span className="ink-stamp-kicker">placebo · verdict</span>
        <span className="ink-stamp-label">{verdictShort(code)}</span>
        {sub && <span className="ink-stamp-sub">{sub}</span>}
      </div>
    </div>
  );
}
