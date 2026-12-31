package `in`.akashk.goldfinch

import java.io.IOException
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.yield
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
        withTimeout(1_000) { session.state.first { it.requests[key]?.retry == true } }
        session.observe(emptyList())
        assertEquals(1, sent.size)
        assertTrue(session.state.value.requests.containsKey(key))
        assertEquals(false, session.state.value.requests[key]?.live)
        session.retryQuestion(key)
        withTimeout(1_000) { session.state.first { it.requests[key]?.notice?.startsWith("The submission was accepted") == true } }
        assertEquals(2, sent.size)
        assertTrue(sent[0] === sent[1])
        assertEquals(response, sent[1].response)
        assertEquals(sent[0].submissionId, sent[1].submissionId)
    }

    @Test
    fun `question attempt is restored after process recreation without automatic retry`() = runBlocking {
        val persistence = FakeQuestionPersistence()
        val sent = mutableListOf<QuestionSubmission>()
        val question = request("""{"id":"q","method":"question-form"}""")
        val key = RequestKey(question.method, question.id)
        val response = Json.parseToJsonElement("""{"outcome":"declined"}""").jsonObject
        val first = RequestSession(
            ConversationOwner("http://backend", "s"),
            this,
            { _, _ -> },
            persistence,
            sendQuestion = {
                sent += it
                throw IOException("connection lost")
            },
        )
        first.observe(listOf(question))
        first.answerQuestion(key, response)
        withTimeout(1_000) { first.state.first { it.requests[key]?.retry == true } }
        val submissionId = sent.single().submissionId

        sent.clear()
        val restored = RequestSession(
            ConversationOwner("http://backend", "s"),
            this,
            { _, _ -> },
            persistence,
            sendQuestion = {
                sent += it
                QuestionResult.Accepted
            },
        )
        assertEquals(emptyList<QuestionSubmission>(), sent)
        restored.observe(listOf(question))
        assertEquals(0, sent.size)
        assertTrue(restored.state.value.requests.getValue(key).retry)
        restored.retryQuestion(key)
        withTimeout(1_000) {
            restored.state.first {
                it.requests[key]?.notice?.startsWith("The submission was accepted") == true
            }
        }

        assertEquals(1, sent.size)
        assertEquals(submissionId, sent.single().submissionId)
        assertEquals(response, sent.single().response)
    }

    @Test
    fun `an uncertain question submission can be forgotten without retrying`() = runBlocking {
        val persistence = FakeQuestionPersistence()
        var sends = 0
        val owner = ConversationOwner("http://backend", "s")
        val question = request("""{"id":"q","method":"question-form"}""")
        val key = RequestKey(question.method, question.id)
        val session = RequestSession(owner, this, { _, _ -> }, persistence, sendQuestion = {
            sends++
            throw IOException("connection lost")
        })
        session.observe(listOf(question))
        session.answerQuestion(key, Json.parseToJsonElement("""{"outcome":"declined"}""").jsonObject)
        withTimeout(1_000) { session.state.first { it.requests[key]?.retry == true } }
        session.dismiss(key)
        assertTrue(session.state.value.requests.isEmpty())
        val restored = RequestSession(owner, this, { _, _ -> }, persistence, sendQuestion = {
            sends++
            QuestionResult.Accepted
        })
        assertTrue(restored.state.value.requests.isEmpty())
        assertEquals(1, sends)
    }

    @Test
    fun `durable save failure blocks the initial question send`() = runBlocking {
        val persistence = FakeQuestionPersistence(writeFailure = true)
        var sends = 0
        val session = RequestSession(
            ConversationOwner("http://backend", "s"),
            this,
            { _, _ -> },
            persistence,
            sendQuestion = { sends++; QuestionResult.Accepted },
        )
        val question = request("""{"id":"q","method":"question-form"}""")
        val key = RequestKey(question.method, question.id)
        session.observe(listOf(question))

        session.answerQuestion(key, Json.parseToJsonElement("""{"outcome":"declined"}""").jsonObject)

        assertEquals(0, sends)
        assertEquals(null, session.state.value.requests[key]?.attempt)
        assertTrue(session.state.value.requests[key]?.notice?.contains("was not submitted") == true)
        assertTrue(session.state.value.persistenceError?.contains("could not be saved") == true)
    }

    @Test
    fun `terminal result and dismissal survive recreation`() = runBlocking {
        val persistence = FakeQuestionPersistence()
        val question = request("""{"id":"q","method":"question-form"}""")
        val key = RequestKey(question.method, question.id)
        val first = RequestSession(
            ConversationOwner("http://backend", "s"),
            this,
            { _, _ -> },
            persistence,
            sendQuestion = { QuestionResult.Settled },
        )
        first.observe(listOf(question))
        first.answerQuestion(key, Json.parseToJsonElement("""{"outcome":"declined"}""").jsonObject)
        withTimeout(1_000) { first.state.first { it.requests[key]?.notice != null } }

        val restored = RequestSession(
            ConversationOwner("http://backend", "s"),
            this,
            { _, _ -> },
            persistence,
            sendQuestion = { QuestionResult.Accepted },
        )
        assertEquals(false, restored.state.value.requests[key]?.live)
        assertEquals(false, restored.state.value.requests[key]?.retry)
        restored.dismiss(key)
        val dismissed = RequestSession(
            ConversationOwner("http://backend", "s"),
            this,
            { _, _ -> },
            persistence,
            sendQuestion = { QuestionResult.Accepted },
        )
        assertTrue(dismissed.state.value.requests.isEmpty())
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

    @Test
    fun `expired controller does not mark a pending input submitted`() = runBlocking {
        val session = RequestSession(
            ConversationOwner("http://backend", "s"),
            this,
            { _, _ -> throw BackendException("Connection expired.", 409, "controller-expired") },
            { QuestionResult.Accepted },
        )
        val input = request("""{"id":"i","method":"input"}""")
        val key = RequestKey(input.method, input.id)
        session.observe(listOf(input))
        session.answerInput(key, "answer")
        withTimeout(1_000) { session.state.first { it.requests[key]?.notice != null } }
        val work = session.state.value.requests.getValue(key)
        assertEquals(false, work.inputSubmitted)
        assertEquals("Connection expired.", work.notice)
    }

    @Test
    fun `selection uses stable option index and retries the exact value after failure`() = runBlocking {
        val sent = mutableListOf<InputResponseValue>()
        val session = RequestSession(
            ConversationOwner("http://backend", "s"),
            this,
            { _, value ->
                sent += value
                if (sent.size == 1) throw IOException("connection lost")
            },
            { QuestionResult.Accepted },
        )
        val request = request("""{"id":"s","method":"select","options":["","duplicate","duplicate"]}""")
        val key = RequestKey(request.method, request.id)
        session.observe(listOf(request))

        assertEquals(null, session.state.value.requests[key]?.selectedOption)
        session.setSelection(key, 2)
        session.answerSelect(key)
        withTimeout(1_000) { session.state.first { it.requests[key]?.working == false } }
        assertEquals(InputResponseValue.Selection("duplicate"), sent.single())
        assertEquals(2, session.state.value.requests[key]?.selectedOption)

        session.answerSelect(key)
        withTimeout(1_000) { session.state.first { it.requests[key]?.inputSubmitted == true } }
        assertEquals(
            listOf(InputResponseValue.Selection("duplicate"), InputResponseValue.Selection("duplicate")),
            sent,
        )
    }

    @Test
    fun `confirm yes no and cancel preserve exact basic response values`() = runBlocking {
        val sent = mutableListOf<InputResponseValue>()
        val session = RequestSession(
            ConversationOwner("http://backend", "s"),
            this,
            { _, value -> sent += value },
            { QuestionResult.Accepted },
        )
        val yes = request("""{"id":"yes","method":"confirm","message":"Yes?"}""")
        val no = request("""{"id":"no","method":"confirm","message":"No?"}""")
        val cancel = request("""{"id":"cancel","method":"select","options":["option"]}""")
        session.observe(listOf(yes, no, cancel))

        session.answerConfirm(RequestKey("confirm", "yes"), true)
        session.answerConfirm(RequestKey("confirm", "no"), false)
        session.cancelRequest(RequestKey("select", "cancel"))
        yield()

        assertEquals(
            listOf(
                InputResponseValue.Confirmation(true),
                InputResponseValue.Confirmation(false),
                InputResponseValue.Cancel,
            ),
            sent,
        )
    }

    @Test
    fun `project trust sends only values offered by the request`() = runBlocking {
        val sent = mutableListOf<InputResponseValue>()
        val session = RequestSession(
            ConversationOwner("http://backend", "s"),
            this,
            { _, value -> sent += value },
            { QuestionResult.Accepted },
        )
        val trustRequests = ProjectTrustResponse.entries.map { response ->
            request(
                """{"id":"${response.name}","method":"project-trust","parent":"C:\\parent"}""",
            )
        }
        val root = request("""{"id":"root","method":"project-trust"}""")
        val confirm = request("""{"id":"confirm","method":"confirm"}""")
        session.observe(trustRequests + listOf(root, confirm))

        ProjectTrustResponse.entries.forEach { response ->
            session.answerProjectTrust(RequestKey("project-trust", response.name), response)
        }
        assertThrows(IllegalArgumentException::class.java) {
            session.answerProjectTrust(
                RequestKey("project-trust", "root"),
                ProjectTrustResponse.TrustParent,
            )
        }
        assertThrows(IllegalArgumentException::class.java) {
            session.answerProjectTrust(
                RequestKey("confirm", "confirm"),
                ProjectTrustResponse.TrustSession,
            )
        }
        val malformed = request("""{"id":"malformed","method":"project-trust","parent":42}""")
        session.observe(trustRequests + listOf(root, confirm, malformed))
        assertThrows(IllegalArgumentException::class.java) {
            session.answerProjectTrust(
                RequestKey("project-trust", "malformed"),
                ProjectTrustResponse.TrustParent,
            )
        }
        yield()

        assertEquals(
            ProjectTrustResponse.entries.map(InputResponseValue::ProjectTrust),
            sent,
        )
    }

    @Test
    fun `uncertain basic response is not retried after the live request disappears`() = runBlocking {
        val session = RequestSession(
            ConversationOwner("http://backend", "s"),
            this,
            { _, _ -> throw IOException("lost response") },
            { QuestionResult.Accepted },
        )
        val request = request("""{"id":"s","method":"select","options":["option"]}""")
        val key = RequestKey(request.method, request.id)
        session.observe(listOf(request))
        session.setSelection(key, 0)
        session.answerSelect(key)
        withTimeout(1_000) { session.state.first { it.requests[key]?.notice != null } }

        session.observe(emptyList())

        assertTrue(session.state.value.requests.isEmpty())
        assertTrue(session.state.value.notice?.contains("no longer pending") == true)
    }

    @Test
    fun `request drafts remain while open and are discarded when removed`() = runBlocking {
        val session = RequestSession(ConversationOwner("http://backend", "s"), this, { _, _ -> }, { QuestionResult.Settled })
        val question = request("""{"id":"q","method":"question-form"}""")
        val key = RequestKey(question.method, question.id)
        val draft = mapOf("field" to QuestionDraft(QuestionAnswer.Custom("unfinished")))
        session.observe(listOf(question))
        session.setDraft(key, draft)
        session.observe(listOf(question))
        assertEquals(draft, session.state.value.requests[key]?.draft)
        session.observe(emptyList())
        assertTrue(session.state.value.requests.isEmpty())
    }

    @Test
    fun `each question result retains its distinct meaning`() = runBlocking {
        for ((result, message) in listOf(
            QuestionResult.Accepted to "accepted",
            QuestionResult.Settled to "already settled",
            QuestionResult.Interrupted to "interrupted",
            QuestionResult.Unknown to "unknown",
        )) {
            val session = RequestSession(ConversationOwner("http://backend", "s"), this, { _, _ -> }, { result })
            val question = request("""{"id":"q","method":"question-form"}""")
            val key = RequestKey(question.method, question.id)
            session.observe(listOf(question))
            session.answerQuestion(key, Json.parseToJsonElement("""{"outcome":"cancelled"}""").jsonObject)
            val work = withTimeout(1_000) { session.state.first { it.requests[key]?.notice != null } }.requests.getValue(key)
            assertTrue(work.notice!!.contains(message))
            assertEquals(result == QuestionResult.Unknown, work.retry)
        }
    }

    @Test
    fun `arrival tracking notices replacements but not unchanged snapshots`() = runBlocking {
        val session = RequestSession(ConversationOwner("http://backend", "s"), this, { _, _ -> }, { QuestionResult.Accepted })
        val first = request("""{"id":"a","method":"editor","title":"Editor"}""")
        val second = request("""{"id":"b","method":"editor","title":"Editor"}""")
        val question = request("""{"id":"q","method":"question-form"}""")
        session.observe(listOf(first, question))
        assertEquals(2L, session.state.value.arrivals)
        session.observe(listOf(question, first))
        assertEquals(2L, session.state.value.arrivals)
        session.observe(listOf(second, question))
        assertEquals(3L, session.state.value.arrivals)
        session.dismiss(RequestKey(second.method, second.id))
        session.observe(listOf(second, question))
        assertEquals(3L, session.state.value.arrivals)
        assertEquals(second, session.state.value.latestArrival)
        session.observe(listOf(second, question))
        assertEquals(3L, session.state.value.arrivals)
    }

    private class FakeQuestionPersistence(
        private var writeFailure: Boolean = false,
    ) : QuestionSubmissionPersistence {
        var stored = emptyList<StoredQuestionSubmission>()

        override fun read(owner: ConversationOwner) = stored

        override fun write(owner: ConversationOwner, submissions: List<StoredQuestionSubmission>) {
            if (writeFailure) throw IOException("disk full")
            stored = submissions
        }
    }
}
