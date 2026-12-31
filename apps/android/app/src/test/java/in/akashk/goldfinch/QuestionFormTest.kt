package `in`.akashk.goldfinch

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class QuestionFormTest {
    private fun form(text: String) = QuestionForm.parse(Json.parseToJsonElement(text).jsonObject)

    @Test
    fun `form and field context are retained for presentation`() {
        val form = form(
            """{"message":"Questions","context":"General context","requestedSchema":{"fieldOrder":["answer"],"properties":{"answer":{"type":"string","context":"Field context"}}}}""",
        )
        assertEquals("General context", form.context)
        assertEquals("Field context", form.fields.single().context)
    }

    @Test
    fun `question context default follows the shared composer preference`() {
        fun settings(text: String) = Json.parseToJsonElement(text).jsonObject.questionContextExpanded()
        assertEquals(true, settings("""{}"""))
        assertEquals(true, settings("""{"composer":{}}"""))
        assertEquals(false, settings("""{"composer":{"questionContextExpanded":false}}"""))
        assertEquals(true, settings("""{"composer":{"questionContextExpanded":true}}"""))
        assertThrows(IllegalArgumentException::class.java) {
            settings("""{"composer":{"questionContextExpanded":"false"}}""")
        }
    }

    @Test
    fun `defaults skips and explicit empty values remain distinct`() {
        val form = form(
            """{"message":"Questions","requestedSchema":{"fieldOrder":["text","choice","many"],"properties":{"text":{"type":"string"},"choice":{"type":"string","enum":["a","b"],"default":"b"},"many":{"type":"array","items":{"type":"string","enum":["x"]},"default":[]}}}}""",
        )
        val draft = form.initialDraft()
        assertEquals(
            """{"outcome":"answered","answers":{"text":{"kind":"skipped"},"choice":{"kind":"selected","value":"b"},"many":{"kind":"multi","values":[]}}}""",
            form.response(draft).toString(),
        )
        val changed = draft + ("text" to QuestionDraft(QuestionAnswer.Value(JsonPrimitive(""))))
        assertEquals(
            """{"outcome":"answered","answers":{"text":{"kind":"value","value":""},"choice":{"kind":"selected","value":"b"},"many":{"kind":"multi","values":[]}}}""",
            form.response(changed).toString(),
        )
    }

    @Test
    fun `required strict numeric and comment constraints are enforced`() {
        val form = form(
            """{"message":"","requestedSchema":{"fieldOrder":["count","choice"],"properties":{"count":{"type":"integer","validation":{"required":true}},"choice":{"type":"string","enum":["a"],"validation":{"strict":true},"allowComment":true}}}}""",
        )
        val initial = form.initialDraft()
        assertThrows(IllegalArgumentException::class.java) { form.response(initial) }
        val invalidNumber = initial + ("count" to QuestionDraft(numericText = "1.5"))
        assertThrows(IllegalArgumentException::class.java) { form.response(invalidNumber) }
        val custom = initial + mapOf(
            "count" to QuestionDraft(QuestionAnswer.Value(JsonPrimitive(3))),
            "choice" to QuestionDraft(QuestionAnswer.Custom("other")),
        )
        assertThrows(IllegalArgumentException::class.java) { form.response(custom) }
        val valid = custom + ("choice" to QuestionDraft(QuestionAnswer.Selected("a"), comment = "note"))
        assertEquals(
            """{"outcome":"answered","answers":{"count":{"kind":"value","value":3},"choice":{"kind":"selected","value":"a","comment":"note"}}}""",
            form.response(valid).toString(),
        )
        val skippedWithComment = valid + ("choice" to QuestionDraft(comment = "note"))
        assertThrows(IllegalArgumentException::class.java) { form.response(skippedWithComment) }
        val staleNumber = valid + ("count" to QuestionDraft(QuestionAnswer.Value(JsonPrimitive(3)), numericText = "4"))
        assertThrows(IllegalArgumentException::class.java) { form.response(staleNumber) }
    }

    @Test
    fun `choice labels and custom multi answers follow the form`() {
        val form = form(
            """{"message":"","requestedSchema":{"fieldOrder":["many"],"properties":{"many":{"type":"array","items":{"type":"string","anyOf":[{"const":"a","title":"Alpha"}]},"optionMetadata":[{"value":"a","description":"Details","recommended":true}],"default":["legacy"]}}}}""",
        )
        assertEquals("Alpha", form.fields[0].options!![0].label)
        assertEquals("Details", form.fields[0].options!![0].description)
        assertEquals(true, form.fields[0].options!![0].recommended)
        val draft = mapOf("many" to QuestionDraft(QuestionAnswer.Multi(listOf("legacy", "a"), "extra")))
        assertEquals(
            """{"outcome":"answered","answers":{"many":{"kind":"multi","values":["legacy","a"],"custom":"extra"}}}""",
            form.response(draft).toString(),
        )
    }

    @Test
    fun `saved answers restore the submitted values instead of form defaults`() {
        val form = form(
            """{"message":"Questions","requestedSchema":{"fieldOrder":["text","choice","many","count","flag","skip"],"properties":{"text":{"type":"string","default":"default"},"choice":{"type":"string","enum":["a"],"allowComment":true},"many":{"type":"array","items":{"type":"string","enum":["x","y"]}},"count":{"type":"integer"},"flag":{"type":"boolean"},"skip":{"type":"string"}}}}""",
        )
        val saved = Json.parseToJsonElement(
            """{"outcome":"answered","answers":{"text":{"kind":"value","value":""},"choice":{"kind":"custom","text":"other","comment":"note"},"many":{"kind":"multi","values":["x"],"custom":"extra"},"count":{"kind":"value","value":3},"flag":{"kind":"value","value":false},"skip":{"kind":"skipped"}}}""",
        ).jsonObject
        val restored = form.submittedDraft(saved)
        assertEquals(QuestionAnswer.Value(JsonPrimitive("")), restored.getValue("text").answer)
        assertEquals(QuestionAnswer.Custom("other"), restored.getValue("choice").answer)
        assertEquals("note", restored.getValue("choice").comment)
        assertEquals(QuestionAnswer.Multi(listOf("x"), "extra"), restored.getValue("many").answer)
        assertEquals(QuestionAnswer.Value(JsonPrimitive(3)), restored.getValue("count").answer)
        assertEquals(QuestionAnswer.Value(JsonPrimitive(false)), restored.getValue("flag").answer)
        assertEquals(QuestionAnswer.Skipped, restored.getValue("skip").answer)
        assertEquals(saved, form.response(restored))
    }

    @Test
    fun `invalid saved answers do not become form defaults`() {
        val form = form(
            """{"message":"Questions","requestedSchema":{"fieldOrder":["answer"],"properties":{"answer":{"type":"string","default":"default"}}}}""",
        )
        val malformed = Json.parseToJsonElement(
            """{"outcome":"answered","answers":{"answer":{"kind":"value","value":false}}}""",
        ).jsonObject
        assertThrows(IllegalArgumentException::class.java) { form.submittedDraft(malformed) }
    }
}
