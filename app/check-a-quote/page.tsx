import { Breadcrumbs } from "../_components/Breadcrumbs";
import { JsonLd } from "../_components/JsonLd";
import { QuoteForm } from "./QuoteForm";
import { CATEGORIES } from "../../lib/registry";
import { longDate } from "../../lib/site/format";
import { breadcrumbGraph } from "../../lib/site/jsonld";
import { pageMetadata } from "../../lib/site/meta";
import { SITE_URL } from "../../lib/site/constants";
import { QUOTE_EXAMPLES, QUOTE_PATH, exampleRequest, quoteEvidence } from "../../lib/site/quote-check";

// Static: the evidence under each example is worked out from the price library when the page is built (no network, nothing typed in by hand).
export const dynamic = "force-static";

export const metadata = pageMetadata({
  title: "Check a home or trade quote against recorded prices",
  description:
    "How to check a quote for home work or a rent before you agree to it: one request with a line per item, and a verdict per line against what people actually paid, with the source and period behind it.",
  path: QUOTE_PATH,
});

export default async function CheckAQuote() {
  const crumbs = [
    { name: "Home", path: "/" },
    { name: "Check a quote", path: QUOTE_PATH },
  ];
  const evidence = await quoteEvidence();
  const categories = CATEGORIES.map((c) => ({ id: c.id, title: c.noun }));
  return (
    <main>
      <JsonLd data={breadcrumbGraph(crumbs)} />
      <Breadcrumbs items={[crumbs[0], { name: crumbs[1].name }]} />
      <h1>Check a quote before you accept it</h1>
      <p className="lede">
        A quote for a heat pump, new windows or a year of rent is one number. ProofPrice puts it beside what other people actually paid, from official records, and says
        whether it sits inside the usual range, above it or below it. A quote with several lines is checked in one request: one verdict per line.
      </p>
      <p className="notice">
        This is information, not a valuation, an offer or advice. A verdict compares a price with past recorded evidence; it does not say whether a quote is fair for your
        particular job. Nothing is converted between currencies or units: if a quote is in a different currency or unit from the evidence, the line says so and gives no verdict.
      </p>

      <h2>How it works</h2>
      <ol>
        <li>
          Pick the kind of price for each line (<code>category</code>), the <code>country</code>, the details that category needs (for example{" "}
          <code>measure</code> for a home upgrade, <code>town</code> and <code>bedrooms</code> for a rent) and the <code>price</code> on the quote. Add{" "}
          <code>quantity</code> when a line is several of the same thing.
        </li>
        <li>
          Send up to 20 lines together as <code>items</code>, a JSON array, to <code>GET /api/v1/check</code> or to the MCP tool <code>pricepaid_check_price</code>.
        </li>
        <li>
          Each line comes back exactly as a single check would: a verdict (within, above or below the typical range, or about, above or below an official average), where the
          price sits, the reasons and cautions, and the evidence with its source and licence. <code>extra.basket</code> counts the lines that look high, typical, low or
          unknown, and adds a total only when every line has a median in the same currency and unit.
        </li>
        <li>One line that cannot be answered never spoils the others: it says why, and the rest are still checked.</li>
      </ol>

      <h2>Worked examples</h2>
      <p className="muted">
        These are request templates: <code>YOUR_QUOTE</code> stands for the number on your quote. The figures beside them are what each line would be compared with, taken
        from the price library when this page was built. They are not quotes and not advice.
      </p>
      {QUOTE_EXAMPLES.map((ex) => (
        <section key={ex.id} id={ex.id}>
          <h3>{ex.title}</h3>
          <p>{ex.story}</p>
          <pre>
            <code>{exampleRequest(ex)}</code>
          </pre>
          <div className="table-wrap">
            <table>
              <caption>What each line is compared with</caption>
              <thead>
                <tr>
                  <th>Line</th>
                  <th>Typical figure</th>
                  <th>Typical range</th>
                  <th>Source and period</th>
                </tr>
              </thead>
              <tbody>
                {evidence[ex.id].map((e) => (
                  <tr key={e.label}>
                    <td>{e.label}</td>
                    {e.figure ? (
                      <>
                        <td>
                          {e.headline} <span className="muted small">{e.unit}, {e.measure}</span>
                        </td>
                        <td>{e.range ? `${e.range}${e.count ? ` (${e.count} records)` : ""}` : "one official figure, no range"}</td>
                        <td>
                          {e.publisher}, {e.period}
                          {e.asOf ? <span className="muted small"> (as of {longDate(e.asOf)})</span> : null}
                        </td>
                      </>
                    ) : (
                      <td colSpan={3} className="muted">
                        Answered live when you ask: this page shows no number for it.
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ))}

      <h2>Build your own request</h2>
      <p>
        Fill in a line for each item on the quote. The form only builds the address in your browser; nothing is sent until you open it, and nothing you type is kept. Details are
        written like <code>measure=heat_pump</code> or <code>town=Dublin, bedrooms=2</code>. What each category accepts is on <a href="/connect">the connect page</a> and in{" "}
        <a href="/openapi.json">openapi.json</a>; which countries are covered is at <a href="/api/v1/coverage" rel="nofollow">/api/v1/coverage</a>.
      </p>
      <QuoteForm categories={categories} origin={SITE_URL} />

      <p className="muted small">
        Prefer to ask in words? An AI client connected to ProofPrice can take the quote as it is written and send these lines for you: <a href="/connect">connect an AI client</a>.
        How the evidence is chosen and what a verdict means: <a href="/method">method</a> and <a href="/trust">trust</a>.
      </p>
    </main>
  );
}
