import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { JsonLd } from "@/components/shell/JsonLd";
import { siteOrigin } from "@/env";
import { profilePage } from "@/lib/content/json-ld";
import { registry } from "@/lib/content/registry";
import type { Period, Project, Skill } from "@/lib/schema";
import "./resume.css";

// The plain résumé, a static page without JavaScript. Each item's element has the item's id, so a
// citation such as `[project-agent]` is also the link `/resume#project-agent`.
export const dynamic = "error";

const { identity, links, ui } = registry.config;
const words = ui.resume;

export const metadata: Metadata = {
  title: `${identity.name} · ${words.title}`,
};

function Sample({ on }: { on: boolean }): ReactNode {
  return on ? <span className="cv__sample type-mono-badge">{words.sample}</span> : null;
}

function Heading({ id, text }: { id: string; text: string }): ReactNode {
  return (
    <h2 id={id} className="cv__h type-label">
      {text}
    </h2>
  );
}

function Years({ period }: { period: Period }): ReactNode {
  return (
    <>
      <time dateTime={period.from}>{period.from}</time>
      {period.to === period.from ? null : (
        <>
          {" – "}
          {period.to === null ? words.present : <time dateTime={period.to}>{period.to}</time>}
        </>
      )}
    </>
  );
}

function ProjectEntry({ project }: { project: Project }): ReactNode {
  return (
    <article id={project.id} className="cv__item">
      <h3 className="cv__t type-card-title">
        {project.title} <Sample on={project.sample} />
      </h3>
      <p className="cv__meta type-caption">
        {project.where} · {project.role} · <Years period={project.period} />
      </p>
      <p className="type-card-text">{project.summary}</p>
      {project.figures.length > 0 ? (
        <dl className="cv__figs">
          {project.figures.map((figure) => (
            <div key={figure.label}>
              <dt className="type-caption">{figure.label}</dt>
              <dd className="type-figure">{figure.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {project.links.length > 0 ? (
        <ul className="cv__links type-label">
          {project.links.map((link) => (
            <li key={link.href}>
              <a href={link.href}>
                {link.label}
                <span className="sr-only">, {project.title}</span>
              </a>
            </li>
          ))}
        </ul>
      ) : null}
    </article>
  );
}

function SkillRows({ skill }: { skill: Skill }): ReactNode {
  return skill.items.map((item, index) => (
    <tr key={item.name} id={index === 0 ? skill.id : undefined}>
      {index === 0 ? (
        <th scope="rowgroup" rowSpan={skill.items.length}>
          {skill.area} <Sample on={skill.sample} />
        </th>
      ) : null}
      <td>{item.name}</td>
      <td>{item.level}</td>
    </tr>
  ));
}

export default function ResumePage(): ReactNode {
  const { about, roles, projects, skills, lab } = registry;
  const titleOf = (id: string): string => {
    const entry = registry.byId(id);
    return entry?.kind === "item" && entry.item.kind === "project" ? entry.item.title : id;
  };
  return (
    <>
      <JsonLd data={profilePage(registry, siteOrigin())} />
      <main id="main" tabIndex={-1} className="cv">
        <p className="cv__back type-label">
          <Link href="/" prefetch={false}>
            {words.back}
          </Link>
        </p>
        <header className="cv__head">
          <h1 className="type-display">{identity.name}</h1>
          <p className="cv__role type-label">
            {identity.role} · {identity.location}
          </p>
          <p className="cv__summary type-body-answer">
            {identity.summary} <Sample on={identity.sample} />
          </p>
          <nav aria-labelledby="cv-links">
            <h2 id="cv-links" className="cv__h type-label">
              {words.links}
            </h2>
            <ul className="cv__links type-label">
              {links.map((link) => (
                <li key={link.href}>
                  <a href={link.href} rel="me">
                    {link.label}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
        </header>

        <section aria-labelledby="cv-about" id={about.id}>
          <Heading id="cv-about" text={words.about} />
          <p className="type-body-answer">
            {about.story} <Sample on={about.sample} />
          </p>
          <h3 className="cv__t type-card-title">{words.principles}</h3>
          <ul className="cv__list type-card-text">
            {about.principles.map((principle) => (
              <li key={principle.id} id={principle.id}>
                {principle.text}
              </li>
            ))}
          </ul>
          <dl className="cv__pairs type-card-text">
            <div>
              <dt>{words.now}</dt>
              <dd>{about.now}</dd>
            </div>
            <div>
              <dt>{words.availability}</dt>
              <dd>{about.contact.availability}</dd>
            </div>
          </dl>
        </section>

        <section aria-labelledby="cv-roles">
          <Heading id="cv-roles" text={words.roles} />
          <ol className="cv__items">
            {roles.map((role) => (
              <li key={role.id} id={role.id} className="cv__item">
                <h3 className="cv__t type-card-title">
                  {role.title} <Sample on={role.sample} />
                </h3>
                <p className="cv__meta type-caption">
                  {role.company === null ? null : `${role.company} · `}
                  <Years period={role.period} />
                </p>
                <p className="type-card-text">{role.scope}</p>
                {role.proof.length > 0 ? (
                  <p className="cv__proof type-caption">
                    {words.proof}:{" "}
                    {role.proof.map((id, index) => (
                      <span key={id}>
                        {index > 0 ? ", " : null}
                        <a href={`#${id}`}>{titleOf(id)}</a>
                      </span>
                    ))}
                  </p>
                ) : null}
              </li>
            ))}
          </ol>
        </section>

        <section aria-labelledby="cv-projects">
          <Heading id="cv-projects" text={words.projects} />
          <div className="cv__items">
            {projects.map((project) => (
              <ProjectEntry key={project.id} project={project} />
            ))}
          </div>
        </section>

        <section aria-labelledby="cv-skills">
          <Heading id="cv-skills" text={words.skills} />
          <table className="cv__table type-card-text">
            <thead>
              <tr>
                <th scope="col">{words.columns.area}</th>
                <th scope="col">{words.columns.skill}</th>
                <th scope="col">{words.columns.level}</th>
              </tr>
            </thead>
            {skills.map((skill) => (
              <tbody key={skill.id}>
                <SkillRows skill={skill} />
              </tbody>
            ))}
          </table>
        </section>

        {lab.length > 0 ? (
          <section aria-labelledby="cv-lab">
            <Heading id="cv-lab" text={words.lab} />
            <ul className="cv__items">
              {lab.map((item) => (
                <li key={item.id} id={item.id} className="cv__item">
                  <h3 className="cv__t type-card-title">
                    {item.href === null ? item.title : <a href={item.href}>{item.title}</a>}{" "}
                    <Sample on={item.sample} />
                  </h3>
                  <p className="cv__meta type-caption">{item.status}</p>
                  <p className="type-card-text">{item.summary}</p>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </main>
    </>
  );
}
