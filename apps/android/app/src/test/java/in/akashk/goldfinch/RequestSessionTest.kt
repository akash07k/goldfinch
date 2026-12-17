package `in`.akashk.goldfinch

import java.io.IOException
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class RequestSessionTest {
    private fun request(text: String): PendingRequest {
        val details = Json.parseToJsonElement(text).jsonObject
        return PendingRequest(details.getValue("id").toString().trim('"'), details.getValue("method").toString().trim('"'), details)
    }

    @Test
    fun `uncertain submission survives removal and retries exactly once on user action`() = runBlocking {
        val sent = mutableListOf<QuestionSubmission>()
        val session = RequestSession(ConversationOwner("http://backend", "s"), this, { _, _ -> }) {
            sent.add(it)
            if (sent.size == 1) throw IOException("connection lost")
            QuestionResult.Accepted
        }
        val question = request("""{"id":"q","method":"question-form"}""")
        val key = RequestKey(question.method, question.id)
        session.observe(listOf(question))
        val response = Json.parseToJsonElement("""{"outcome":"declined"}""").jsonObject
        session.answerQuestion(key, response)
        withTimeout(1_000) { session.state.first { it[key]?.retry == true } }
        session.observe(emptyList())
        assertEquals(1, sent.size)
        assertTrue(session.state.value.containsKey(key))
        session.retryQuestion(key)
        withTimeout(1_000) { session.state.first { it[key]?.notice?.startsWith("The submission was accepted") == true } }
        assertEquals(2, sent.size)
        assertTrue(sent[0] === sent[1])
        assertEquals(response, sent[1].response)
        assertEquals(sent[0].submissionId, sent[1].submissionId)
    }

    @Test
    fun `unsupported requests cannot be answered through input endpoint`() = runBlocking {
        var sends = 0
        val session = RequestSession(ConversationOwner("http://backend", "s"), this, { _, _ -> sends++ }, { QuestionResult.Accepted })
        val signIn = request("""{"id":"i","method":"input","mcpAuthorizationUrl":"https://example.com"}""")
        val select = request("""{"id":"j","method":"select"}""")
        session.observe(listOf(signIn, select))
        assertThrows(IllegalArgumentException::class.java) {
            session.answerInput(RequestKey(signIn.method, signIn.id), "answer")
        }
        assertThrows(IllegalArgumentException::class.java) {
            session.answerInput(RequestKey(select.method, select.id), null)
        }
        assertEquals(0, sends)
    }
}
