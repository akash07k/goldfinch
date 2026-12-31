package `in`.akashk.goldfinch

import android.text.Html
import java.text.BreakIterator
import org.intellij.markdown.flavours.gfm.GFMFlavourDescriptor
import org.intellij.markdown.html.HtmlGenerator
import org.intellij.markdown.parser.MarkdownParser

fun messagePreview(markdown: String): String {
    val flavour = GFMFlavourDescriptor()
    val tree = MarkdownParser(flavour).buildMarkdownTreeFromString(markdown)
    val html = HtmlGenerator(markdown, tree, flavour).generateHtml()
    val text = Html.fromHtml(html, Html.FROM_HTML_MODE_COMPACT).toString()
    return shortenPreview(text)
}

internal fun shortenPreview(text: String): String {
    val readable = text.replace(Regex("\\s+"), " ").trim()
    if (readable.codePointCount(0, readable.length) <= 300) return readable
    val limit = readable.offsetByCodePoints(0, 300)
    val boundary = BreakIterator.getWordInstance().apply { setText(readable) }.preceding(limit + 1)
    val prefix = if (boundary == BreakIterator.DONE) "" else readable.substring(0, boundary).trimEnd()
    return if (prefix.isEmpty()) "Message truncated" else "$prefix\u2026"
}
