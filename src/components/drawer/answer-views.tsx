import { Fragment, type ReactNode, type Ref } from "react";
import type { AnswerCard, Ui } from "@/lib/schema";
import type { AnswerPaneView, DraftView, PaneCard } from "@/lib/run/selectors";
import { TypedText } from "@/components/board/TypedText";
import { periodText } from "@/lib/period";

// The Answer tab's views, without hooks, so the island and /e2e/states can both render them. Every
// word comes from the config, a card or an event.

export type AnswerWords = Ui["answer"];

// A featured query's id and the chip's label.
export type ChipView = { readonly id: string; readonly label: string };

function Chips(props: { label: string; chips: readonly ChipView[] }): ReactNode {
  if (props.chips.length === 0) return null;
  return (
    <div className="follow">
      <span className="type-mono-badge">{props.label}</span>
      {props.chips.map((chip) => (
        <button className="chip type-chip" type="button" key={chip.id} data-chip-id={chip.id}>
          {chip.label}
        </button>
      ))}
    </div>
  );
}

function Head(props: {
  kind: string;
  tool: string | null;
  sample: boolean;
  words: AnswerWords;
}): ReactNode {
  return (
    <div className="card__k type-mono-badge">
      <span>{props.kind}</span>
      {props.tool === null ? null : <code>{props.tool}</code>}
      {props.sample ? <span className="sample type-mono-badge">{props.words.sample}</span> : null}
    </div>
  );
}

function Proof(props: { titles: readonly string[]; words: AnswerWords }): ReactNode {
  if (props.titles.length === 0) return null;
  return (
    <p className="type-card-text">
      {props.words.proof}: {props.titles.join(", ")}
    </p>
  );
}

function CardBody(props: { card: AnswerCard; words: AnswerWords }): ReactNode {
  const { card, words } = props;
  switch (card.card) {
    case "role":
      return (
        <>
          <h3 className="type-card-title">{card.title}</h3>
          <p className="type-card-text">
            {card.company === null ? null : `${card.company} · `}
            {periodText(card.period, words.present)} · {card.scope}
          </p>
          <Proof titles={card.proof.map((proof) => proof.title)} words={words} />
        </>
      );
    case "skill":
      return (
        <>
          <h3 className="type-card-title">{card.area}</h3>
          <div className="lvl">
            {card.items.map((item) => (
              <Fragment key={item.name}>
                <span>{item.name}</span>
                <em>{item.level}</em>
              </Fragment>
            ))}
          </div>
          <Proof titles={card.proof.map((proof) => proof.title)} words={words} />
        </>
      );
    case "project":
      return (
        <>
          <h3 className="type-card-title">
            {card.title} · {card.role}
          </h3>
          <p className="type-caption">
            {card.where} · {periodText(card.period, words.present)}
          </p>
          <p className="type-card-text">{card.text}</p>
          {card.figures.length === 0 ? null : (
            <div className="figs">
              {card.figures.map((figure) => (
                <div key={figure.label}>
                  <b>{figure.value}</b>
                  <span>{figure.label}</span>
                </div>
              ))}
            </div>
          )}
          {card.tags.length + card.links.length === 0 ? null : (
            <div className="tags">
              {card.tags.map((tag) => (
                <span key={tag}>{tag}</span>
              ))}
              {card.links.map((link) => (
                <a key={link.href} href={link.href}>
                  {link.label}
                  <span className="sr-only">, {card.title}</span>
                </a>
              ))}
            </div>
          )}
        </>
      );
    case "story":
      return <p className="type-card-text">{card.story}</p>;
    case "now":
      return <p className="type-card-text">{card.now}</p>;
    case "principles":
      return (
        <>
          {card.principles.map((principle) => (
            <p className="type-card-text" key={principle.id}>
              {principle.text}
            </p>
          ))}
        </>
      );
    case "contact":
      return (
        <>
          {card.email === null ? null : <h3 className="type-card-title">{card.email}</h3>}
          <p className="type-card-text">{card.availability}</p>
          {card.links.length === 0 ? null : (
            <div className="tags">
              {card.links.map((link) => (
                <a key={link.href} href={link.href}>
                  {link.label}
                </a>
              ))}
            </div>
          )}
        </>
      );
    case "lab":
      // The link reads as its own address, without the scheme.
      return (
        <>
          <h3 className="type-card-title">{card.title}</h3>
          <p className="type-card-text">{card.summary}</p>
          <div className="tags">
            <span>{card.status}</span>
            {card.href === null ? null : <a href={card.href}>{linkText(card.href)}</a>}
          </div>
        </>
      );
    case "draft":
      return null;
  }
}

export function linkText(href: string): string {
  const url = new URL(href);
  return `${url.host}${url.pathname}`.replace(/\/$/, "");
}

export function AnswerCardView(props: { item: PaneCard; words: AnswerWords }): ReactNode {
  const { item, words } = props;
  if (item.card.card === "draft") return null;
  return (
    <article
      className="card"
      data-card={item.card.card}
      data-tool={item.tool ?? undefined}
      data-seq={item.seq}
    >
      <Head kind={item.card.card} tool={item.tool} sample={item.card.sample} words={words} />
      <CardBody card={item.card} words={words} />
    </article>
  );
}

const SKELETON = ["a", "b", "c"] as const;

// The cards, then the draft card on a run that asked for approval. Nothing when there is neither.
function cardList(
  cards: readonly PaneCard[],
  draft: ReactNode,
  words: AnswerWords,
  ref: Ref<HTMLDivElement> | undefined,
): ReactNode {
  if (cards.length === 0 && draft === null) return null;
  return (
    <div className="cards" ref={ref}>
      {cards.map((item) => (
        <AnswerCardView item={item} words={words} key={item.card.id} />
      ))}
      {draft}
    </div>
  );
}

export function AnswerPaneBody(props: {
  view: Exclude<AnswerPaneView, { kind: "welcome" }>;
  words: AnswerWords;
  suggestions: readonly ChipView[];
  followUps: (queryId: string) => readonly ChipView[];
  // For the island, which lands each card as it mounts.
  cardsRef?: Ref<HTMLDivElement>;
  // How much of the answer line is typed so far. The whole line when absent.
  lineShown?: string;
  // A contact run's draft card. The island renders it with its form, /e2e/states without.
  draft?: { readonly kicker: string; readonly render: (view: DraftView) => ReactNode };
}): ReactNode {
  const { view, words } = props;
  switch (view.kind) {
    case "composing":
      return (
        <>
          <div className="ans-k type-mono-badge">{words.composing}</div>
          <div className="cards">
            {SKELETON.map((key) => (
              <div className="card card--sk" key={key} aria-hidden="true">
                <i />
                <i />
                <i />
                <i />
              </div>
            ))}
          </div>
        </>
      );
    case "refused":
      return (
        <>
          <div className="ans-k type-mono-badge">{words.refused}</div>
          <h2 className="ans-t type-display">{view.prompt}</h2>
          <ul className="ans-checks">
            {view.checks.map((check) => (
              <li className="type-body-answer" key={check.name} data-check={check.name}>
                <code className="type-mono-tag">{check.name}</code> {check.detail}
              </li>
            ))}
          </ul>
          <Chips label={words.next} chips={props.suggestions} />
        </>
      );
    case "declined":
      // A run the model's provider declined, with the cards its tools returned before that.
      return (
        <>
          <div className="ans-k type-mono-badge">{words.declined}</div>
          <h2 className="ans-t type-display">{view.prompt}</h2>
          {null}
          {cardList(view.cards, null, words, props.cardsRef)}
          <p className="ans-line type-body-answer">{words.declinedLine}</p>
          {view.checks.length === 0 ? null : (
            <ul className="ans-checks">
              {view.checks.map((check) => (
                <li className="type-body-answer" key={check.name} data-check={check.name}>
                  <code className="type-mono-tag">{check.name}</code> {check.detail}
                </li>
              ))}
            </ul>
          )}
          <Chips label={words.next} chips={props.suggestions} />
        </>
      );
    case "error":
      // The cards that arrived before the error, then its message. Each child keeps the position it
      // has in the answer's fragment below, so React keeps the same card elements and no card lands
      // twice. The `null` stands for the unfinished answer line.
      return (
        <>
          <div className="ans-k type-mono-badge">{words.error}</div>
          {view.prompt === null ? null : <h2 className="ans-t type-display">{view.prompt}</h2>}
          {null}
          {cardList(view.cards, null, words, props.cardsRef)}
          <p className="ans-line type-body-answer">{view.message}</p>
          <Chips label={words.next} chips={props.suggestions} />
        </>
      );
    case "answer": {
      const draft = view.draft === null || props.draft === undefined ? null : view.draft;
      return (
        <>
          <div className="ans-k type-mono-badge">
            {draft === null ? words.kicker : props.draft?.kicker}
          </div>
          <h2 className="ans-t type-display">{view.prompt}</h2>
          {view.line.length === 0 ? null : (
            <p className="ans-line type-body-answer">
              <TypedText text={view.line} shown={props.lineShown ?? view.line} reserve />
            </p>
          )}
          {cardList(
            view.cards,
            draft === null ? null : (
              <Fragment key={`${draft.runId}:${draft.callId}`}>
                {props.draft?.render(draft)}
              </Fragment>
            ),
            words,
            props.cardsRef,
          )}
          {view.sources.length === 0 ? null : (
            <div className="sources type-mono-badge">
              <span>{words.sources}</span>
              {view.sources.map((id) => (
                <code key={id}>{id}</code>
              ))}
            </div>
          )}
          {view.followUpsOf === null ? null : (
            <Chips label={words.next} chips={props.followUps(view.followUpsOf)} />
          )}
        </>
      );
    }
  }
}
