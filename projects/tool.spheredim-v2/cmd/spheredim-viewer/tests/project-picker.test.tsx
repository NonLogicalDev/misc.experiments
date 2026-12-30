import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ProjectCards, ProjectPicker } from "../src/workspace/ProjectPicker";

const projects = [
  { id: "house", title: "Walk", url: "https://other.example/ignored" },
  { id: "garden", title: "Walk", url: "/projects/garden/" },
  { id: "scan", title: "", url: "/projects/scan/" },
];

test("the current project is named before the catalog arrives", () => {
  const html = renderToStaticMarkup(<ProjectPicker project={projects[0]} />);
  expect(html).toContain("Walk");
});

function readCards(current: string, thumbnails: Record<string, string>) {
  const html = renderToStaticMarkup(<ProjectCards projects={projects} current={current} thumbnails={thumbnails} />);
  const cards: Record<string, { active: boolean; text: string; image?: string }> = {};
  let href: string;
  new HTMLRewriter()
    .on("[href]", {
      element(el) {
        href = el.getAttribute("href")!;
        cards[href] = { active: el.getAttribute("aria-current") === "page", text: "" };
      },
      text(chunk) { cards[href].text += chunk.text; },
    })
    .on("[href] [src]", {
      element(el) { cards[href].image = el.getAttribute("src")!; },
    })
    .transform(html);
  return cards;
}

test("duplicate titles show distinct IDs and each thumbnail belongs to its own project", () => {
  const cards = readCards("garden", { garden: "/thumbs/garden.jpg" });
  const house = cards["/projects/house/"], garden = cards["/projects/garden/"];
  expect(house.text).toContain("Walk");
  expect(house.text).toContain("house");
  expect(garden.text).toContain("Walk");
  expect(garden.text).toContain("garden");
  expect(garden.active).toBe(true);
  expect(house.active).toBe(false);
  expect(garden.image).toBe("/thumbs/garden.jpg");
  expect(house.image).toBeUndefined();
});

test("without thumbnails or a current project, all projects still have local links", () => {
  const cards = readCards("gone", {});
  expect(cards["/projects/scan/"].text).toContain("scan");
  for (const { id } of projects) {
    const card = cards["/projects/" + id + "/"];
    expect(card.active).toBe(false);
    expect(card.image).toBeUndefined();
  }
});
