import { useEffect, useState } from "react";
import { SecMark } from "../home/HomeSections";
import { Link } from "../../router";
import type { SpeedInfo } from "../../speedApi";
import { fmtTokS, fmtX, getSpeed, sameModelRows } from "../../speedApi";

/** The home page's speed band: measured writing speed on Ultra-fast vs the same model on standard serving. */
export function SpeedBand() {
  const [info, setInfo] = useState<SpeedInfo | null>(null);
  useEffect(() => {
    let gone = false;
    getSpeed()
      .then((d) => !gone && setInfo(d))
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, []);
  const u = info?.benchmark?.lanes.ultra;
  const s = info?.benchmark?.lanes.standard;
  if (!u?.decode_median_tok_s || !s?.decode_median_tok_s) return null;
  const prod = sameModelRows(info?.production ?? []);
  const pu = prod.find((r) => r.ultra);
  const ps = prod.find((r) => !r.ultra);
  const max = Math.max(u.decode_median_tok_s, s.decode_median_tok_s);
  return (
    <section className="hm-sec sp-band" aria-labelledby="sp-band-title">
      <div className="sp-band-text">
        <header className="hm-sec-head stack">
          <SecMark n="02" eyebrow="Speed · Fireworks Ultra-fast" />
          <h2 id="sp-band-title" className="hm-sec-title">
            The look-alikes are written at {fmtTokS(u.decode_median_tok_s)} tokens a second.
          </h2>
          <p className="hm-sec-lede">
            The same model on standard serving writes {fmtTokS(s.decode_median_tok_s)}: {fmtX(info?.benchmark?.headline?.decode_x)}{" "}
            slower, measured call by call on the same prompts.
            {pu?.decode_median_tok_s && ps?.decode_median_tok_s
              ? ` Across ${(pu.calls + ps.calls).toLocaleString("en-US")} calls in real trials: ${fmtTokS(pu.decode_median_tok_s)} against ${fmtTokS(ps.decode_median_tok_s)}.`
              : ""}
          </p>
        </header>
        <div className="hm-step-actions">
          <Link to="/speed" className="hm-btn">
            <span aria-hidden="true">▶</span> Race them yourself
          </Link>
          <Link to="/speed" className="hm-link">
            How it was measured <span aria-hidden="true">→</span>
          </Link>
        </div>
      </div>
      <figure className="sp-band-fig" aria-label={`Writing speed per request: Ultra-fast ${fmtTokS(u.decode_median_tok_s)}, standard serving ${fmtTokS(s.decode_median_tok_s)} tokens a second`}>
        <figcaption className="micro">writing speed per request · median · tokens/s</figcaption>
        {[
          { k: "Ultra-fast", v: u.decode_median_tok_s, n: u.answered, cls: "ultra" },
          { k: "Standard serving", v: s.decode_median_tok_s, n: s.answered, cls: "standard" },
        ].map((r) => (
          <div key={r.k} className={`sp-band-bar ${r.cls}`}>
            <span className="sp-band-k">{r.k}</span>
            <div className="sp-band-track">
              <i style={{ width: `${(r.v / max) * 100}%` }} />
            </div>
            <span className="sp-band-v">
              <b>{fmtTokS(r.v)}</b>
              <i>{r.n} calls</i>
            </span>
          </div>
        ))}
        <p className="sp-band-note micro">same model · DeepSeek V4.1 Flash · same prompts · pre-registered benchmark</p>
      </figure>
    </section>
  );
}
