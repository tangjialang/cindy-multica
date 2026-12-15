// Replace the URI scheme delimiter for mentions that can run work or notify people.
// Issue and project links are informational and can remain clickable.
function neutralizeActionMentions(text) {
  return text.replace(/mention:\/\/(?=(?:agent|squad|member|all)\/)/gi, 'mention：//');
}

module.exports = { neutralizeActionMentions };
