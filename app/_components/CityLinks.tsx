import { cityPages } from "../../lib/site/city-pages";

/** A sentence linking every city page, for the trust, sources and status pages. Renders nothing when no city has enough data. */
export function CityLinks({ lead }: { lead: string }) {
  const pages = cityPages();
  if (!pages.length) return null;
  return (
    <p>
      {lead}{" "}
      {pages.map((p, i) => (
        <span key={p.path}>
          {i > 0 && ", "}
          <a href={p.path}>{p.name}</a>
        </span>
      ))}
      . Each shows its figures with the source, licence, period, sample size and date, labelled paid, official statistic or posted.
    </p>
  );
}
