import { Breadcrumbs } from "./Breadcrumbs";
import { JsonLd } from "./JsonLd";
import { noFullStop, shortLicence, shortPublisher } from "../../lib/site/answer-pages";
import { cityPageGraph } from "../../lib/site/jsonld";
import { cityPages, type CityPage as CityPageModel } from "../../lib/site/city-pages";
import { int, longDate } from "../../lib/site/format";

/** One city: every section the library can back with real figures, each figure labelled paid, official statistic or posted. */
export function CityPage({ page }: { page: CityPageModel }) {
  const crumbs = [
    { name: "Home", path: "/" },
    { name: "Prices", path: "/prices" },
    { name: page.countryName, path: `/prices/${page.countrySlug}` },
    { name: page.name, path: page.path },
  ];
  const others = cityPages().filter((c) => c.path !== page.path);
  const checks = page.sections.filter((s) => s.checkPath);
  return (
    <main>
      <JsonLd data={cityPageGraph(page, crumbs)} />
      <Breadcrumbs items={[...crumbs.slice(0, 3), { name: page.name }]} />
      <h1>{page.h1}</h1>
      <p className="lede">
        {page.topics.charAt(0).toUpperCase() + page.topics.slice(1)} for {page.name}
        {page.local ? ` (${page.local})` : ""}, {page.countryName}, from official data. Every figure says what kind of price it is, how many records
        stand behind it, the period it covers, where it comes from and the date of our copy. Newest figures of {longDate(page.asOf)}.
      </p>
      <ul className="small">
        <li>
          <strong>Paid</strong>: recorded sale prices from a land or property register. Never asking prices.
        </li>
        <li>
          <strong>Official statistic</strong>: an average or median that a statistics office or regulator publishes. We pass it on with its period; it
          has no range of ours, and a sample size only where the publisher gives one.
        </li>
        <li>
          <strong>Posted</strong>: the price a filling station displays, not a receipt.
        </li>
      </ul>

      {page.sections.map((s) => (
        <section key={s.id} id={s.id} aria-label={s.heading}>
          <h2>{s.heading}</h2>
          <p className="muted">Where this applies: {s.scope}.</p>
          <div className="table-wrap">
            <table>
              <caption>
                {s.heading} in {page.name}: figures of {longDate(s.asOf)} or the period shown
              </caption>
              <thead>
                <tr>
                  <th>Figure</th>
                  <th className="num">Value</th>
                  <th className="num">Typical range (10th to 90th percentile)</th>
                  <th className="num">Records</th>
                  <th>Period</th>
                  <th>Kind</th>
                  <th>As of</th>
                </tr>
              </thead>
              <tbody>
                {s.figures.map((f) => (
                  <tr key={f.id}>
                    <td>
                      {f.label}
                      {f.changeText ? (
                        <>
                          <br />
                          <span className="muted small">{f.changeText}</span>
                        </>
                      ) : null}
                    </td>
                    <td className="num">
                      {f.valueText} <span className="muted small">{f.unit}, {f.measure}</span>
                    </td>
                    <td className="num">{f.rangeText ?? <span className="muted">none (official statistic)</span>}</td>
                    <td className="num">{f.n !== null ? int(f.n) : <span className="muted">official statistic</span>}</td>
                    <td>{f.periodText}</td>
                    <td>{f.kindLabel}</td>
                    <td>
                      <time dateTime={f.asOf}>{longDate(f.asOf)}</time>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {s.figures.some((f) => f.caveat) && <p className="caveat">{[...new Set(s.figures.map((f) => f.caveat).filter(Boolean))].join(" ")}</p>}
          <p className="cite">
            Source: {noFullStop(shortPublisher(s.source.publisher))} (<a href={`/sources#${s.source.id}`}>{s.source.name}</a>). Licence:{" "}
            <a href={s.source.licence_url}>{shortLicence(s.source.licence)}</a>. {s.source.attribution} {s.basis}
          </p>
          {s.checkPath && (
            <p className="small">
              Check a price against this figure:{" "}
              <a href={s.checkPath} rel="nofollow">
                {s.checkPath}
              </a>
            </p>
          )}
        </section>
      ))}

      <h2>Questions people ask about {page.name}</h2>
      {page.sections.map((s) => (
        <div key={s.id}>
          <h3>{s.question}</h3>
          <p>{s.answer}</p>
        </div>
      ))}

      {checks.length > 0 && (
        <>
          <h2>Check a price you were quoted</h2>
          <p>
            Each link below asks ProofPrice a plain sentence and gets back whether the price is typical, with the source behind it. The examples use today&apos;s
            figure above as the price; change the number in the sentence to the price you were actually quoted.
          </p>
          <ul>
            {checks.map((s) => (
              <li key={s.id}>
                <a href={s.checkPath!} rel="nofollow">
                  {s.checkQuestion}
                </a>
              </li>
            ))}
          </ul>
          <p className="muted small">
            Add <code>?question=</code> and your own sentence to <code>/api/v1/check</code>, or use the <code>pricepaid_check_price</code> MCP tool. See{" "}
            <a href="/connect">how to connect</a>.
          </p>
        </>
      )}

      {page.notShown.length > 0 && (
        <>
          <h2>Not on this page</h2>
          <p className="muted">We leave a section out rather than show a thin or borrowed figure.</p>
          <ul>
            {page.notShown.map((n) => (
              <li key={n.id}>
                <strong>{n.heading}</strong>: {n.why}
              </li>
            ))}
          </ul>
        </>
      )}

      <h2>More</h2>
      <ul>
        {others.map((c) => (
          <li key={c.path}>
            <a href={c.path}>
              Prices in {c.name}, {c.countryName}
            </a>
          </li>
        ))}
        <li>
          <a href={`/prices/${page.countrySlug}`}>All price pages for {page.countryName}</a>
        </li>
        <li>
          <a href="/sources">Every source, its licence and its limits</a>, <a href="/method">the method</a> and <a href="/trust">how we earn trust</a>
        </li>
      </ul>
      <p className="muted small">Information, not a valuation or offer. Ranges describe past recorded prices. Rebuilt when the daily price library is deployed.</p>
    </main>
  );
}
