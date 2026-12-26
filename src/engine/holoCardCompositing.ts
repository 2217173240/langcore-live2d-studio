/** Premultiplied flat-card color, shared by the Studio shader and the embedded HTML viewer. */
export const FLAT_CARD_COMPOSITE = `
vec4 compositeFlatCard(vec3 background, vec4 art, float mask, float clearGlass) {
  float fill = clearGlass > 0.5 ? mask * 0.14 : mask;
  vec3 tint = clearGlass > 0.5 ? vec3(0.68, 0.85, 0.98) : background;
  return vec4(mix(tint * fill, art.rgb, art.a), fill + (1.0 - fill) * art.a);
}
`;
