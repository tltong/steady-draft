const monthFormat = new Intl.DateTimeFormat("en-MY", { month: "long", year: "numeric", timeZone: "UTC" });
const fullDate = new Intl.DateTimeFormat("en-MY", {
  weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC",
});
const monthDate = month => new Date(month + "-01T00:00:00Z");

export function adjacentMonth(month, offset) {
  const first = monthDate(month);
  first.setUTCMonth(first.getUTCMonth() + offset);
  return first.toISOString().slice(0, 7);
}

export function renderMondayCalendar({ month, first, last, selected, title, days, busy = false }) {
  const monthStart = monthDate(month);
  const offset = (monthStart.getUTCDay() + 6) % 7;
  const monthEnd = new Date(monthStart);
  monthEnd.setUTCMonth(monthEnd.getUTCMonth() + 1, 0);
  const cells = document.createDocumentFragment();
  for (let space = 0; space < offset; space += 1) cells.append(document.createElement("span"));
  for (let day = 1; day <= monthEnd.getUTCDate(); day += 1) {
    const iso = month + "-" + String(day).padStart(2, "0");
    const selectable = (offset + day - 1) % 7 === 0 && (!first || iso >= first) && (!last || iso <= last);
    const button = document.createElement("button");
    button.type = "button";
    button.className = "diet-calendar-day";
    button.textContent = day;
    button.setAttribute("aria-label", fullDate.format(new Date(iso + "T00:00:00Z")));
    button.disabled = !selectable || busy;
    if (selectable) {
      button.dataset.date = iso;
      button.setAttribute("aria-pressed", String(iso === selected));
    }
    cells.append(button);
  }
  title.textContent = monthFormat.format(monthStart);
  days.replaceChildren(cells);
}
