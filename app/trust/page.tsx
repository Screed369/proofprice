import { Breadcrumbs } from "../_components/Breadcrumbs";
import { CityLinks } from "../_components/CityLinks";
import { CONTACT } from "../../lib/site/constants";
import { pageMetadata } from "../../lib/site/meta";
import { dateTimeUtc } from "../../lib/site/format";
import { sourceCards } from "../../lib/site/sources";
import { liveTrustView } from "../../lib/site/trust-live";
import { ERROR_WINDOW_DAYS } from "../../lib/site/trust";
import { MIN_PUBLISH } from "../../lib/stats";

// Built from live internal data (registry, the library that ships with the deployment, the usage meter) and cached for about an hour.
export const dynamic = "force-static";
export const revalidate = 3600;

export const metadata = pageMetadata({
  title: "How ProofPrice earns trust",
  description:
    "Official sources only, a source and licence on every answer, aggregates only and no range worked out from fewer than 5 records, asking prices never shown as paid prices, and how each source is checked before and after it goes live.",
  path: "/trust",
});

export default async function Trust() {
  const view = await liveTrustView();
  const cards = sourceCards();
  const collected = cards.filter((c) => c.collected).length;
  return (
    <main>
      <Breadcrumbs items={[{ name: "Home", path: "/" }, { name: "Trust" }]} />
      <h1>How ProofPrice earns trust</h1>
      <p className="lede">
        A price is only useful if you can check where it came from. These are the rules we keep, and how we check that we keep them.
      </p>


      <h2>Live figures</h2>
      <p>
        These numbers are worked out when the page is built from our own systems, not typed in, and the page refreshes about once an hour. Each
        one shows the time it is as of. Where a figure cannot be worked out it says &ldquo;not available&rdquo; and never a guess.
      </p>
      <div className="table-wrap">
        <table>
          <caption>Live figures, as of {dateTimeUtc(view.asOf)}</caption>
          <thead>
            <tr>
              <th>Figure</th>
              <th className="num">Now</th>
              <th>As of</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Tools an AI can call</td>
              <td className="num">{view.tools.text}</td>
              <td>{dateTimeUtc(view.tools.asOf)}</td>
            </tr>
            <tr>
              <td>Official sources</td>
              <td className="num">{view.sources.text}</td>
              <td>{dateTimeUtc(view.sources.asOf)}</td>
            </tr>
            <tr>
              <td>Library freshness: sources the daily collector visited in the last {view.freshness.maxAgeHours} hours</td>
              <td className="num">{view.freshness.text}</td>
              <td>
                {dateTimeUtc(view.freshness.asOf)}
                {view.freshness.newestVisit ? `; newest visit ${dateTimeUtc(view.freshness.newestVisit)}` : ""}
              </td>
            </tr>
            <tr>
              <td>Sources whose last collection failed, where a recent copy of ours would answer</td>
              <td className="num">{view.fromCopy.text}</td>
              <td>{dateTimeUtc(view.fromCopy.asOf)}</td>
            </tr>
            <tr>
              <td>Real questions in the last {ERROR_WINDOW_DAYS} days that ended in an error</td>
              <td className="num">
                {view.errors.state === "figure" ? `${view.errors.text} (${view.errors.errors} of ${view.errors.questions})` : view.errors.text}
              </td>
              <td>{view.errors.state === "figure" ? `counts to ${view.errors.asOf} (UTC)` : dateTimeUtc(view.errors.asOf)}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p>
        <strong>Freshness</strong> is the same count our daily check makes: sources that feed the price library and were visited by the daily
        collector within {view.freshness.maxAgeHours} hours. A visit that failed still counts as a visit here; failures are listed next. The
        state of each source is on <a href="/status">/status</a>.
      </p>
      {view.fromCopy.ids && view.fromCopy.ids.length > 0 ? (
        <p>
          Right now these sources&apos; last collection reported an error, so if their publisher is down an answer would come from our own copy,
          marked as a copy and dated: {view.fromCopy.ids.map((r) => r.id).join(", ")}. We do not know from this page whether a publisher is down
          at this moment; we know the last collection failed.
        </p>
      ) : null}
      <p>
        <strong>Share of questions that ended in an error</strong> counts real questions from outside (not our own checks, not connection
        handshakes, not search crawlers) whose answer was an error on our side or the source&apos;s. A wrong request from a caller, or a place with
        no data, is not an error here. It comes from an anonymous count with no addresses or identifiers (see <a href="/privacy">privacy</a>).
      </p>

      <h2>Official and licensed sources only</h2>
      <p>
        Every figure comes from official open data, licensed data, partner data or (later) verified receipts. Today that is{" "}
        {cards.length} official sources, each listed with its publisher, licence and limits on <a href="/sources">/sources</a>. We do not
        scrape sites in breach of their terms. Where a publisher&apos;s licence wording is still being confirmed, the licence line on{" "}
        <a href="/sources">/sources</a> says so.
      </p>

      <h2>What every answer carries</h2>
      <ul>
        <li>
          <strong>Source and licence:</strong> the publisher, a link to the licence and the attribution line to show when you reuse the figure.
        </li>
        <li>
          <strong>Sample size:</strong> how many records the figure is built from. A published official average or median (the price type
          &ldquo;official statistic&rdquo;, for example a household energy price from a statistics office) is the publisher&apos;s own figure,
          passed on as published. It carries a sample size only where the publisher gives one; otherwise the sample size is empty.
        </li>
        <li>
          <strong>Period:</strong> the dates the records cover. For an official statistic, also the reference period the publisher states.
        </li>
        <li>
          <strong>Confidence:</strong> for a figure we work out from records, high is 50 or more records, medium is 15 to 49, low is{" "}
          {MIN_PUBLISH} to 14. A published official average or median is marked high because it is the publisher&apos;s own figure for its
          stated period. That mark is not a count of records, and an official statistic comes without a range.
        </li>
        <li>
          <strong>Reliability:</strong> a plainer label than confidence. It says whether the figure is an official figure with a record count, an
          official average or median with no count, built from records (15 or more) or thin (5 to 14), our own copy because the official source
          did not respond, or not enough data. Each answer also says the date of its newest data (<code>data_as_of</code>, <code>data_age_days</code>)
          and what to try next (<code>suggestions</code>).
        </li>
        <li>
          <strong>Method:</strong> a plain description of how the median and the typical range (10th to 90th percentile) were worked out, or,
          for an official statistic, which figure the publisher published. See <a href="/method">/method</a>.
        </li>
        <li>
          <strong>Price type:</strong> whether the figure is a recorded sale price, a posted price, a contract or reimbursement price, or a
          published official average or median.
        </li>
      </ul>

      <h2>Aggregates only, and never a thin figure</h2>
      <p>
        We publish ranges, not individual records. For home sales we never return an address or any personal data. We never publish a figure
        that we work out from fewer than {MIN_PUBLISH} records: below that, the answer says there is not enough data. A published official
        average or median is different: it is the publisher&apos;s own figure, passed on as published with its reference period, and we do not
        count records for it. See the <a href="/privacy">privacy notice</a>.
      </p>

      <h2>Asking prices are never shown as paid prices</h2>
      <p>
        Home figures are recorded sale prices. Fuel figures are posted pump prices, and they are labelled that way, because they are what each
        station displays, not a receipt. A listing or asking price is never presented as something people paid.
      </p>

      <h2>How a source is checked before it goes live</h2>
      <ol>
        <li>
          <strong>Found.</strong> We identify the official publisher and the dataset.
        </li>
        <li>
          <strong>Licence checked.</strong> We record the licence, its link and the attribution line, and what the data may and may not be used
          for.
        </li>
        <li>
          <strong>Real format proven from a server.</strong> We fetch the real file or feed from a server and build the reader against what it
          actually returns, not against its documentation.
        </li>
        <li>
          <strong>Tests.</strong> Automated tests run against a sample copied from the real format.
        </li>
        <li>
          <strong>Preview checks.</strong> The source is tried on a private preview deployment before it reaches the public site.
        </li>
        <li>
          <strong>Production smoke tests.</strong> After release, each source&apos;s example request is run against the live site and must
          return a valid answer.
        </li>
      </ol>
      <p>
        After release, every live source is monitored twice a day. The state of the daily price library is on <a href="/status">/status</a>.
      </p>

      <h2>The daily price library</h2>
      <p>
        Once a day we take a snapshot of each source that supports history ({collected} today) and keep, for each place and item, only the
        median, the 10th to 90th percentile and the count. Days with fewer than {MIN_PUBLISH} records are not kept. The latest figures are
        published as pages you can read at <a href="/prices">/prices</a>.
      </p>
      <CityLinks lead="You can see the rules at work on the city pages:" />


      <h2>Licences in use</h2>
      <p>The sources group by licence family like this. Wording that does not fit a named family is grouped under the publisher&apos;s own terms of
        use; the exact wording and link for each source are on <a href="/sources">/sources</a>, including any licence we have not yet confirmed.</p>
      <ul>
        {view.licences.map((l) => (
          <li key={l.name}>
            <strong>{l.name}</strong>: {l.count} {l.count === 1 ? "source" : "sources"}
          </li>
        ))}
      </ul>
      <p>Counts as of {dateTimeUtc(view.asOf)}.</p>

      <h2>What kind of price each source gives</h2>
      <p>
        Every answer says whether its figure is a price actually paid, a posted price or an official average. We never show one as another.
        Today&apos;s sources, by kind of price (as of {dateTimeUtc(view.asOf)}):
      </p>
      <ul>
        {view.priceTypes.map((t) => (
          <li key={t.type}>
            <strong>{t.label}</strong>: {t.count} {t.count === 1 ? "source" : "sources"}
          </li>
        ))}
      </ul>

      <h2>Signed proofs</h2>
      <p>
        Every ok answer and every price-check verdict can carry a small signed proof of what the official records showed, which anyone can check
        for free without trusting whoever shows it. It proves which source, period and method produced the figure and that it was not altered. It
        does not prove a price is right or fair. How they work: <a href="/proofs">Signed Price Proofs</a>; the full open specification:{" "}
        <a href="/proofs/spec">/proofs/spec</a>.
      </p>

      <h2>Corrections</h2>
      <p>
        If you think a figure is wrong, report a wrong figure to <a href={`mailto:${CONTACT}`}>{CONTACT}</a>. Tell us the request you made and
        what you expected. If the mistake is ours, we correct it. If the official source is wrong, we cannot change the publisher&apos;s data.
        We do not promise a turnaround time.
      </p>

      <h2>Limits</h2>
      <p>
        ProofPrice gives information, not a valuation, quote or offer. Ranges describe past recorded prices. Read the{" "}
        <a href="/terms">terms of use</a> before you rely on a figure for a big decision.
      </p>

      <p>
        See also: <a href="/method">Method</a> · <a href="/privacy">Privacy</a> · <a href="/terms">Terms</a> · <a href="/status">Status</a> ·{" "}
        <a href="/sources">Sources</a> · <a href="/proofs">Price proofs</a> · <a href="/proofs/spec">Proof spec</a>
      </p>
    </main>
  );
}
