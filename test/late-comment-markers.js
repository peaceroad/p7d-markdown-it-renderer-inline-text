// Simulate a plugin expanding a shorthand after literal line filtering.
// This exercises late deletion and its diagnostics with real markers.
export const lateCommentMarkers = (md) => {
  md.core.ruler.after('comment_line_delete', 'expand_comment_shorthand', (state) => {
    for (const block of state.tokens) {
      if (block.type === 'inline') block.content = block.content.replace(/^@(★|%%)/gm, '$1')
    }
  })
}
