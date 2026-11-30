export function renderCoachPhoto(current, source, alt) {
  const existing = current.getAttribute("src");
  const photo = existing && existing !== source ? current.cloneNode(false) : current;
  photo.alt = alt;
  photo.hidden = !source;
  if (source && photo.getAttribute("src") !== source) photo.setAttribute("src", source);
  if (!source) photo.removeAttribute("src");
  // A reused image can keep displaying its previous photo while the new one loads.
  if (photo !== current) current.replaceWith(photo);
  return photo;
}
