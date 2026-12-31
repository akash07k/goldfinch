package `in`.akashk.goldfinch

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Assert.assertSame
import org.junit.Test

class TranscriptMessagesTest {
    @Test
    fun `copying empty response text preserves the clipboard`() {
        var clipboard = "existing clipboard"
        assertTrue(!copyMessageText("") { clipboard = it })
        assertTrue(!copyMessageText(" \n") { clipboard = it })
        assertEquals("existing clipboard", clipboard)
        assertTrue(copyMessageText("Answer") { clipboard = it })
        assertEquals("Answer", clipboard)
    }

    private fun entry(id: String, message: String): TranscriptEntry = TranscriptEntry(
        id,
        Json.parseToJsonElement("""{"type":"message","message":$message}""").jsonObject,
    )

    private fun connected(transcript: Transcript) = ConnectionState(
        endpoint = "endpoint",
        sessionId = transcript.sessionId,
        connected = true,
        conversationSynced = true,
        conversation = ConversationState(
            transcript = transcript,
            idle = true,
            canSend = true,
            steering = emptyList(),
            followUp = emptyList(),
            recalls = emptyList(),
        ),
    )

    @Test
    fun `settlement snapshots preserve unchanged projected rows`() {
        fun session(content: String) = Json.parseToJsonElement(
            """{"sessionId":"one","idle":true,"transcriptWindow":{"revision":"revision","anchor":"source","limit":50},"entries":[""" +
                """{"id":"user","entry":{"type":"message","message":{"role":"user","content":"Question"}}},""" +
                """{"id":"live","entry":{"type":"message","id":"source","message":{"role":"assistant","content":[{"type":"text","text":"$content"}]}}}]}""",
        ).jsonObject
        val projector = TranscriptProjector()
        val first = transcriptSnapshot(session("Done"), null)
        val before = projector.project(first)
        val persisted = transcriptSnapshot(session("Done"), first)
        val after = projector.project(persisted)
        assertSame(before.rows.first(), after.rows.first())
        assertSame(before.rows.last(), after.rows.last())
        val changed = transcriptSnapshot(session("Changed"), persisted)
        val changedProjection = projector.project(changed)
        assertEquals("Changed", changedProjection.settled.last().markdown)
        val freshEntries = changed.entries.map { it.copy(entry = Json.parseToJsonElement(it.entry.toString()).jsonObject) }
        val next = entry("next", """{"role":"user","content":"Next"}""")
        val appended = projector.project(changed.copy(entries = freshEntries + next))
        assertSame(changedProjection.rows.first(), appended.rows.first())
    }

    @Test
    fun `projection failures remain visible and recovery silently reestablishes history`() {
        val first = entry("first", """{"role":"assistant","content":[{"type":"text","text":"First"}]}""")
        val second = entry("second", """{"role":"assistant","content":[{"type":"text","text":"Second"}]}""")
        val third = entry("third", """{"role":"assistant","content":[{"type":"text","text":"Third"}]}""")
        val invalid = entry("invalid", """{"role":"user","content":[{"type":"unknown"}]}""")
        val presenter = TranscriptPresentation()
        val original = Transcript("one", listOf(first), null)
        assertTrue(presenter.present(connected(original)).announcements.isEmpty())
        val broken = connected(original.copy(entries = listOf(first, invalid)))
        val failure = presenter.present(broken)
        assertSame(broken, failure.state)
        assertTrue(failure.result!!.isFailure)
        assertTrue(failure.errorFor(broken)!!.startsWith("Invalid"))
        val newerBroken = connected(original.copy(entries = listOf(first, invalid, second)))
        assertTrue(failure.errorFor(newerBroken)!!.startsWith("Updating transcript. Previous attempt failed:"))
        val laterFailure = presenter.present(newerBroken)
        assertSame(newerBroken, laterFailure.state)
        assertTrue(laterFailure.result!!.isFailure)
        val recovered = original.copy(entries = listOf(first, second))
        assertTrue(presenter.present(connected(recovered)).announcements.isEmpty())
        assertEquals(
            listOf("Assistant response 3."),
            presenter.present(connected(recovered.copy(entries = recovered.entries + third))).announcements,
        )
    }

    @Test
    fun `failed live projections preserve the settled row cache`() {
        val presenter = TranscriptPresentation()
        val first = entry("first", """{"role":"assistant","content":[{"type":"text","text":"First"}]}""")
        val base = Transcript("one", listOf(first), null)
        val initial = presenter.present(connected(base)).result!!.getOrThrow()
        fun streaming(id: String, kind: String) = StreamingMessage(
            id, Json.parseToJsonElement("""{"role":"assistant","content":[{"type":"$kind","text":"Live"}]}""").jsonObject,
        )
        val firstFailure = base.copy(streaming = streaming("live", "unknown"))
        val secondFailure = base.copy(streaming = streaming("live", "unsupported"))
        assertTrue(presenter.present(connected(firstFailure)).result!!.isFailure)
        assertTrue(presenter.present(connected(secondFailure)).result!!.isFailure)
        val recovered = base.copy(streaming = streaming("live", "text"))
        val final = presenter.present(connected(recovered)).result!!.getOrThrow()
        assertSame(initial.rows.single(), final.rows.single())
    }

    @Test
    fun `older pages and session switches establish silent baselines`() {
        val recent = entry("recent", """{"role":"assistant","content":[{"type":"text","text":"Recent"}]}""")
        val older = entry("older", """{"role":"assistant","content":[{"type":"text","text":"Older"}]}""")
        val later = entry("later", """{"role":"assistant","content":[{"type":"text","text":"Later"}]}""")
        val presenter = TranscriptPresentation()
        val initial = Transcript("one", listOf(recent), null, hasOlder = true)
        assertTrue(presenter.present(connected(initial)).announcements.isEmpty())
        val paged = initial.copy(entries = listOf(older, recent))
        assertTrue(presenter.present(connected(paged)).announcements.isEmpty())
        assertEquals(1, presenter.present(connected(paged.copy(entries = paged.entries + later))).announcements.size)
        val switched = paged.copy(sessionId = "two", entries = listOf(older, recent, later))
        assertTrue(presenter.present(connected(switched)).announcements.isEmpty())
    }

    @Test
    fun `empty presentation announces the first new response`() {
        val presenter = TranscriptPresentation()
        val empty = Transcript("one", emptyList(), null)
        assertTrue(presenter.present(connected(empty)).announcements.isEmpty())
        val response = entry("first", """{"role":"assistant","content":[{"type":"text","text":"First"}]}""")
        val added = presenter.present(connected(empty.copy(entries = listOf(response))))
        assertEquals(listOf("Assistant response 1."), added.announcements)
    }

    @Test
    fun `coalesced reconnect resets the announcement baseline`() {
        val first = entry("first", """{"role":"assistant","content":[{"type":"text","text":"First"}]}""")
        val second = entry("second", """{"role":"assistant","content":[{"type":"text","text":"Second"}]}""")
        val third = entry("third", """{"role":"assistant","content":[{"type":"text","text":"Third"}]}""")
        val presenter = TranscriptPresentation()
        val initial = Transcript("one", listOf(first), null)
        val firstState = connected(initial).copy(transcriptActivity = TranscriptActivityMarker(continuity = 1))
        assertTrue(presenter.present(firstState).announcements.isEmpty())
        val recovered = initial.copy(entries = listOf(first, second))
        val afterReconnect = connected(recovered).copy(transcriptActivity = TranscriptActivityMarker(continuity = 2))
        assertTrue(presenter.present(afterReconnect).announcements.isEmpty())
        val latest = afterReconnect.copy(conversation = afterReconnect.conversation!!.copy(
            transcript = recovered.copy(entries = recovered.entries + third),
        ))
        assertEquals(listOf("Assistant response 3."), presenter.present(latest).announcements)
    }

    @Test
    fun `projection boundary rejects paging and session changes while allowing streamed text`() {
        val stream = StreamingMessage("live", Json.parseToJsonElement(
            """{"role":"assistant","content":[{"type":"text","text":"One"}]}""",
        ).jsonObject)
        val state = Transcript("one", listOf(entry("user", """{"role":"user","content":"Question"}""")), stream)
        val updated = state.copy(streaming = stream.copy(message = Json.parseToJsonElement(
            """{"role":"assistant","content":[{"type":"text","text":"One two"}]}""",
        ).jsonObject))
        assertTrue(sameProjectionBoundary(state, updated))
        assertTrue(!sameProjectionBoundary(state, updated.copy(entries = state.entries.toList())))
        assertTrue(!sameProjectionBoundary(state, updated.copy(hasOlder = true)))
        assertTrue(!sameProjectionBoundary(state, updated.copy(sessionId = "two")))
        assertTrue(!sameProjectionBoundary(state, updated.copy(streaming = null)))
    }

    @Test
    fun `send review requires the exact successfully presented transcript`() {
        val stream = StreamingMessage("live", Json.parseToJsonElement(
            """{"role":"assistant","content":[{"type":"text","text":"One"}]}""",
        ).jsonObject)
        val transcript = Transcript("one", emptyList(), stream)
        val state = connected(transcript)
        val presentation = TranscriptPresentation().present(state)
        assertTrue(presentation.canReviewSend(state))
        val updated = transcript.copy(streaming = stream.copy(message = Json.parseToJsonElement(
            """{"role":"assistant","content":[{"type":"text","text":"One two"}]}""",
        ).jsonObject))
        assertTrue(sameProjectionBoundary(transcript, updated))
        assertTrue(!presentation.canReviewSend(connected(updated)))
        assertTrue(!presentation.canReviewSend(state.copy(connected = false)))
        assertTrue(!presentation.canReviewSend(state.copy(sessionId = "other")))
        val broken = transcript.copy(entries = listOf(entry("bad", """{"role":"user","content":[{"type":"unknown"}]}""")))
        val failure = TranscriptPresentation().present(connected(broken))
        assertTrue(!failure.canReviewSend(connected(broken)))
    }

    @Test
    fun `keeps a response together and associates tool results`() {
        val transcript = Transcript(
            sessionId = "one",
            entries = listOf(
                entry("user", """{"role":"user","content":[{"type":"text","text":"Hello"},{"type":"image"}]}"""),
                entry("assistant", """{"role":"assistant","content":[{"type":"text","text":"# First"},{"type":"toolCall","id":"c","name":"read"}]}"""),
                entry("result", """{"role":"toolResult","toolCallId":"c","toolName":"read","isError":false}"""),
                entry("more", """{"role":"assistant","content":[{"type":"text","text":"[Link](https://example.com)"}]}"""),
            ),
            streaming = null,
        )
        val messages = conversationMessages(transcript)
        assertEquals(listOf("user", "assistant"), messages.map { it.id })
        assertEquals("Hello\n[Image]", messages[0].markdown)
        assertEquals("# First\n\n[Link](https://example.com)", messages[1].markdown)
        assertEquals(listOf(MessageTool("c", "read", ToolStatus.Success)), messages[1].tools)
        assertEquals(
            listOf("assistant:response:1", "more:response:1"),
            messages[1].segments.map(MessageSegment::id),
        )
        assertEquals("# First", messages[1].segments[0].copyText())
        assertEquals("[Link](https://example.com)", messages[1].segments[1].copyText())
    }

    @Test
    fun `visible custom responses become extension segments and hidden custom stays silent`() {
        val transcript = Transcript(
            "one",
            listOf(
                entry("visible", """{"role":"custom","content":"Shown","display":true}"""),
                entry("hidden", """{"role":"custom","content":"Hidden","display":false}"""),
            ),
            null,
        )
        val segments = conversationMessages(transcript).single().segments
        assertEquals(listOf("Extension response 1"), segments.map(MessageSegment::title))
        assertEquals("Shown", segments.single().copyText())
    }

    @Test
    fun `response tracker establishes silent baselines and announces new segments once`() {
        val tracker = TranscriptAnnouncementTracker()
        val historical = conversationMessages(
            Transcript(
                "one",
                listOf(entry("one", """{"role":"assistant","content":[{"type":"text","text":"Old"}]}""")),
                null,
            ),
        )
        assertTrue(tracker.update(historical).isEmpty())
        assertTrue(tracker.update(historical).isEmpty())
        tracker.reset()
        assertTrue(tracker.update(historical).isEmpty())
        val current = conversationMessages(
            Transcript(
                "one",
                listOf(
                    entry("one", """{"role":"assistant","content":[{"type":"text","text":"Old"}]}"""),
                    entry("two", """{"role":"assistant","content":[{"type":"text","text":"New"}]}"""),
                ),
                null,
            ),
        )
        assertEquals(listOf("Assistant response 2."), tracker.update(current))
        assertTrue(tracker.update(current).isEmpty())
    }

    @Test
    fun `empty baseline allows the first live response to announce`() {
        val tracker = TranscriptAnnouncementTracker()
        assertTrue(tracker.update(emptyList()).isEmpty())
        val live = conversationMessages(
            Transcript(
                "one",
                emptyList(),
                StreamingMessage(
                    "first",
                    Json.parseToJsonElement(
                        """{"role":"assistant","content":[{"type":"text","text":"First"}]}""",
                    ).jsonObject,
                ),
            ),
        )
        assertEquals(listOf("Assistant response 1, in progress."), tracker.update(live))
    }

    @Test
    fun `waiting for synchronized snapshot keeps restored history silent`() {
        val tracker = TranscriptAnnouncementTracker()
        val restored = conversationMessages(
            Transcript(
                "one",
                listOf(
                    entry("one", """{"role":"assistant","content":[{"type":"text","text":"One"}]}"""),
                    entry("two", """{"role":"assistant","content":[{"type":"text","text":"Two"}]}"""),
                ),
                null,
            ),
        )
        assertTrue(tracker.update(emptyList()).isEmpty())
        tracker.reset()
        assertTrue(tracker.update(restored).isEmpty())
    }

    @Test
    fun `waiting for page projection keeps older responses silent`() {
        val tracker = TranscriptAnnouncementTracker()
        val recent = conversationMessages(Transcript(
            "one", listOf(entry("recent", """{"role":"assistant","content":[{"type":"text","text":"Recent"}]}""")), null,
        ))
        val older = conversationMessages(Transcript(
            "one", listOf(
                entry("older", """{"role":"assistant","content":[{"type":"text","text":"Older"}]}"""),
                entry("recent", """{"role":"assistant","content":[{"type":"text","text":"Recent"}]}"""),
            ), null,
        ))
        val newer = conversationMessages(Transcript(
            "one", listOf(
                entry("recent", """{"role":"assistant","content":[{"type":"text","text":"Recent"}]}"""),
                entry("new", """{"role":"assistant","content":[{"type":"text","text":"New"}]}"""),
            ), null,
        ))
        assertTrue(tracker.update(recent).isEmpty())
        assertTrue(tracker.update(recent, ready = false, resetWhilePending = false).isEmpty())
        assertEquals(listOf("Assistant response 2."), tracker.update(newer))
        assertTrue(tracker.update(recent, ready = false).isEmpty())
        assertTrue(tracker.update(older).isEmpty())
    }

    @Test
    fun `assistant responses become separate list rows while user turns stay together`() {
        val messages = conversationMessages(
            Transcript(
                "one",
                listOf(
                    entry("user", """{"role":"user","content":[{"type":"text","text":"Hello"}]}"""),
                    entry("one", """{"role":"assistant","content":[{"type":"text","text":"One"}]}"""),
                    entry("two", """{"role":"assistant","content":[{"type":"text","text":"Two"}]}"""),
                    entry("three", """{"role":"assistant","content":[{"type":"text","text":"Three"}]}"""),
                ),
                null,
            ),
        )

        val items = conversationListItems(messages)
        assertEquals(
            listOf("You", "Assistant response 1", "Assistant response 2", "Assistant response 3"),
            items.map(ConversationListItem::label),
        )
        assertEquals(listOf("Hello", "One", "Two", "Three"), items.map(ConversationListItem::markdown))
        assertEquals(4, items.map(ConversationListItem::id).distinct().size)
        assertEquals(
            listOf(null, "one:response:1", "two:response:1", "three:response:1"),
            items.map { it.segment?.id },
        )
    }

    @Test
    fun `streaming tool status remains visible while details stay excluded`() {
        val live = Json.parseToJsonElement(
            """{"role":"assistant","content":[{"type":"toolCall","id":"c","name":"shell"},{"type":"text","text":"Working"}]}""",
        ).jsonObject
        val transcript = Transcript("one", emptyList(), StreamingMessage("live", live), mapOf("c" to ToolStatus.Running))
        val message = conversationMessages(transcript).single()
        assertEquals("Working", message.markdown)
        assertEquals(listOf(MessageTool("c", "shell", ToolStatus.Running)), message.tools)
        assertTrue(message.segments.single().streaming)
        assertEquals(
            listOf(PartKind.Tool, PartKind.Text),
            message.segments.single().parts.map(MessagePart::kind),
        )
    }

    @Test
    fun `unsupported message content fails rather than disappearing`() {
        val transcript = Transcript("one", listOf(entry("user", """{"role":"user","content":[{"type":"unknown"}]}""")), null)
        assertThrows(IllegalArgumentException::class.java) { conversationMessages(transcript) }
    }

    @Test
    fun `response failures do not change original Markdown`() {
        val transcript = Transcript(
            "one",
            listOf(
                entry("response", """{"role":"assistant","content":[{"type":"text","text":"**Partial**"}],"stopReason":"error","errorMessage":"Network error"}"""),
                entry("success", """{"role":"assistant","content":[{"type":"text","text":"Done"}]}"""),
            ),
            null,
        )
        val message = conversationMessages(transcript).single()
        assertEquals("**Partial**\n\nDone", message.markdown)
        assertEquals(listOf("Response attempt failed: Network error"), message.errors)
        assertEquals(listOf("Response attempt failed: Network error"), detailErrors(message, message.segments[0]))
        assertTrue(detailErrors(message, message.segments[1]).isEmpty())
    }

    @Test
    fun `a stopped response is not described as a failed attempt`() {
        val transcript = Transcript(
            "one",
            listOf(entry("response", """{"role":"assistant","content":[{"type":"text","text":"Partial"}],"stopReason":"aborted","errorMessage":"Request was aborted"}""")),
            null,
        )
        val message = conversationMessages(transcript).single()
        assertEquals("Partial", message.markdown)
        assertEquals(listOf("Request was aborted"), message.errors)
    }

    @Test
    fun `prepending a partial turn preserves response identity and tool details`() {
        val call = entry("call", """{"role":"assistant","content":[{"type":"toolCall","id":"c","name":"read"}]}""")
        val later = entry("later", """{"role":"assistant","content":[{"type":"text","text":"Done"}]}""")
        val result = entry("result", """{"role":"toolResult","toolCallId":"c","toolName":"read","isError":false,"content":[{"type":"text","text":"result"}]}""")
        val partial = conversationMessages(Transcript("one", listOf(later, result), null, hasOlder = true))
        val full = conversationMessages(Transcript("one", listOf(call, later, result), null))
        assertEquals("Loaded assistant response 1", partial.single().segments.first().title)
        assertEquals("Loaded activity", partial.single().segments.last().title)
        assertEquals(
            conversationListItems(partial).first().id,
            conversationListItems(full)[1].id,
        )
        assertEquals("result", full.single().segments.first().parts.single().tool!!.result)
    }

    @Test
    fun `orphaned detail becomes unavailable when paging joins it to the call`() {
        val result = entry("result", """{"role":"toolResult","toolCallId":"c","toolName":"read","isError":false,"content":[{"type":"text","text":"result"}]}""")
        val call = entry("call", """{"role":"assistant","content":[{"type":"toolCall","id":"c","name":"read","arguments":{"path":"file"}}]}""")
        val projector = TranscriptProjector()
        val before = projector.project(Transcript("one", listOf(result), null, hasOlder = true))
        val opened = before.settled.single()
        val segmentId = opened.segments.single().id
        assertEquals(opened, before.detail(opened, segmentId))

        val after = projector.project(Transcript("one", listOf(call, result), null))
        assertNull(after.detail(opened, segmentId))
        assertEquals("result", after.settled.single().segments.single().parts.single().tool!!.result)
    }

    @Test
    fun `pending selections do not require a matching transcript entry`() {
        val projected = TranscriptProjector().project(Transcript("one", emptyList(), null))
        for (id in listOf("steering:0", "follow-up:0")) {
            val message = ConversationMessage(id, MessageRole.User, "Pending", emptyList())
            assertEquals(message, MessageSelection.Pending(message).resolve(projected))
            assertEquals(message, MessageSelection.Pending(message).resolve(null))
            assertNull(MessageSelection.Transcript(message, null).resolve(projected))
        }
    }

    @Test
    fun `shell output includes truncation and saved output notices`() {
        val shell = entry("shell", """{"role":"bashExecution","command":"ls","output":"partial","truncated":true,"fullOutputPath":"saved.txt"}""")
        val message = conversationMessages(Transcript("one", listOf(shell), null)).single()
        assertTrue(message.markdown.contains("Output truncated. Full output: saved.txt"))
    }

    @Test
    fun `streaming changes reuse settled rows and retain response navigation`() {
        val entries = listOf(
            entry("user", """{"role":"user","content":"Question"}"""),
            entry("first", """{"role":"assistant","content":[{"type":"text","text":"Earlier"}]}"""),
        )
        fun transcript(text: String) = Transcript(
            "one", entries,
            StreamingMessage("live", Json.parseToJsonElement(
                """{"role":"assistant","content":[{"type":"text","text":"$text"}]}""",
            ).jsonObject),
        )
        val projector = TranscriptProjector()
        val before = projector.project(transcript("Hello"))
        val after = projector.project(transcript("Hello again"))
        assertSame(before.settled, after.settled)
        assertSame(before.rows, after.rows)
        val expected = conversationListItems(conversationMessages(transcript("Hello again")))
        val actual = after.rows + listOfNotNull(after.liveRow)
        assertEquals(expected.map { it.id }, actual.map { it.id })
        assertEquals(expected.map { it.label }, actual.map { it.label })
        assertEquals(expected.map { it.markdown }, actual.map { it.markdown })
        val live = requireNotNull(after.live)
        val detail = requireNotNull(after.detail(live, live.segments.single().id))
        assertEquals(listOf("first:response:1", "live:response:1"), detail.segments.map { it.id })
        assertEquals("Hello again", detail.segments.last().copyText())
        val settled = projector.project(transcript("Hello again").copy(
            entries = entries + entry("live", """{"role":"assistant","content":[{"type":"text","text":"Hello again"}]}"""),
            streaming = null,
        ))
        assertEquals(actual.map { it.id }, settled.rows.map { it.id })
    }

    @Test
    fun `live projection preserves partial labels and streamed tool results`() {
        val call = entry("call", """{"role":"assistant","content":[{"type":"toolCall","id":"c","name":"read"}]}""")
        val projector = TranscriptProjector()
        val assistant = Transcript(
            "one", listOf(call),
            StreamingMessage("live", Json.parseToJsonElement(
                """{"role":"assistant","content":[{"type":"text","text":"Done"}]}""",
            ).jsonObject),
            hasOlder = true,
        )
        assertEquals("Loaded assistant response 2", projector.project(assistant).live!!.segments.single().title)
        val result = assistant.copy(streaming = StreamingMessage("result", Json.parseToJsonElement(
            """{"role":"toolResult","toolCallId":"c","toolName":"read","isError":false,"content":[{"type":"text","text":"value"}]}""",
        ).jsonObject))
        val projected = projector.project(result)
        assertEquals(conversationMessages(result), projected.settled)
        assertEquals("value", projected.settled.single().segments.single().parts.single().tool!!.result)
    }

    @Test
    fun `live completion and tool results reuse earlier settled rows`() {
        val entries = listOf(
            entry("user", """{"role":"user","content":"Question"}"""),
            entry("earlier", """{"role":"assistant","content":[{"type":"text","text":"Earlier"}]}"""),
            entry("call", """{"role":"assistant","content":[{"type":"toolCall","id":"c","name":"read"}]}"""),
        )
        val projector = TranscriptProjector()
        val state = Transcript("one", entries, null)
        val before = projector.project(state)
        val result = state.copy(streaming = StreamingMessage("result", Json.parseToJsonElement(
            """{"role":"toolResult","toolCallId":"c","toolName":"read","isError":false,"content":[{"type":"text","text":"value"}]}""",
        ).jsonObject))
        val during = projector.project(result)
        assertSame(before.rows.first(), during.rows.first())
        assertSame(before.rows[1], during.rows[1])
        assertEquals(conversationMessages(result), during.settled)
        val completed = result.copy(
            streaming = null,
            entries = entries + entry("result", result.streaming!!.message.toString()),
        )
        val after = projector.project(completed)
        assertSame(before.rows.first(), after.rows.first())
        assertSame(before.rows[1], after.rows[1])
        assertEquals(conversationMessages(completed), after.settled)
        val final = completed.copy(entries = completed.entries + entry(
            "answer", """{"role":"assistant","content":[{"type":"text","text":"Done"}]}""",
        ))
        val finalProjection = projector.project(final)
        assertSame(before.rows.first(), finalProjection.rows.first())
        assertSame(before.rows[1], finalProjection.rows[1])
        assertEquals(conversationMessages(final), finalProjection.settled)
    }

    @Test
    fun `incremental projection matches complete projection across response and activity boundaries`() {
        val entries = listOf(
            entry("one", """{"role":"assistant","content":[{"type":"text","text":""},{"type":"toolCall","id":"c","name":"read","arguments":{"path":"a"}}]}"""),
            entry("two", """{"role":"assistant","content":[{"type":"thinking","thinking":"Reasoning"},{"type":"text","text":"Next"}],"stopReason":"error","errorMessage":"Failure"}"""),
            entry("result", """{"role":"toolResult","toolCallId":"c","toolName":"read","isError":false,"content":[{"type":"text","text":"Value"}]}"""),
            entry("orphan", """{"role":"toolResult","toolCallId":"other","toolName":"write","isError":true,"content":[{"type":"text","text":"Problem"}]}"""),
            entry("extension", """{"role":"custom","content":"Notice","display":true}"""),
            entry("hidden", """{"role":"custom","content":"Hidden","display":false}"""),
            entry("user", """{"role":"user","content":"Another question"}"""),
            entry("new", """{"role":"assistant","content":[{"type":"toolCall","id":"c","name":"new"}]}"""),
            entry("new-result", """{"role":"toolResult","toolCallId":"c","toolName":"new","isError":false,"content":[{"type":"text","text":"New result"}]}"""),
        )
        val projector = TranscriptProjector()
        var current = Transcript("one", emptyList(), null, hasOlder = true)
        projector.project(current)
        for (next in entries) {
            current = current.copy(entries = current.entries + next, tools = mapOf("c" to ToolStatus.Running))
            val projected = projector.project(current)
            assertEquals(conversationMessages(current), projected.settled)
            assertEquals(
                conversationListItems(conversationMessages(current)).map { it.id to it.markdown },
                projected.rows.map { it.id to it.markdown },
            )
        }
        val replacement = current.copy(entries = listOf(entries.last()), hasOlder = false)
        assertEquals(conversationMessages(replacement), projector.project(replacement).settled)
        val switched = current.copy(sessionId = "two", entries = listOf(entries.first()))
        assertEquals(conversationMessages(switched), projector.project(switched).settled)
    }

    @Test
    fun `coalesced entries reuse earlier rows and preserve full projection`() {
        val initial = Transcript("one", listOf(
            entry("user", """{"role":"user","content":"Question"}"""),
            entry("call", """{"role":"assistant","content":[{"type":"toolCall","id":"c","name":"read"}]}"""),
        ), null)
        val projector = TranscriptProjector()
        val before = projector.project(initial)
        val advanced = initial.copy(entries = initial.entries + listOf(
            entry("result", """{"role":"toolResult","toolCallId":"c","toolName":"read","isError":false,"content":[{"type":"text","text":"value"}]}"""),
            entry("answer", """{"role":"assistant","content":[{"type":"text","text":"Done"}]}"""),
        ))
        val after = projector.project(advanced)
        assertSame(before.rows.first(), after.rows.first())
        assertEquals(conversationMessages(advanced), after.settled)
    }

    @Test
    fun `partial titles come from the page boundary rather than orphan activity`() {
        val projector = TranscriptProjector()
        var state = Transcript("one", listOf(
            entry("user", """{"role":"user","content":"Question"}"""),
            entry("orphan", """{"role":"toolResult","toolCallId":"c","toolName":"read","isError":false}"""),
        ), null)
        projector.project(state)
        state = state.copy(entries = state.entries + entry(
            "answer", """{"role":"assistant","content":[{"type":"text","text":"Done"}]}""",
        ))
        assertEquals(conversationMessages(state), projector.project(state).settled)
        val extension = Transcript("two", emptyList(), StreamingMessage(
            "extension", Json.parseToJsonElement("""{"role":"custom","content":"Notice","display":true}""").jsonObject,
        ), hasOlder = true)
        assertEquals(conversationMessages(extension), projector.project(extension).settled)
    }

    @Test
    fun `tool status updates change only affected settled rows`() {
        val entries = listOf(
            entry("one", """{"role":"user","content":"First"}"""),
            entry("answer", """{"role":"assistant","content":[{"type":"text","text":"Earlier"}]}"""),
            entry("two", """{"role":"user","content":"Second"}"""),
            entry("call", """{"role":"assistant","content":[{"type":"toolCall","id":"c","name":"read"}]}"""),
        )
        val projector = TranscriptProjector()
        val transcript = Transcript("one", entries, null)
        val initial = projector.project(transcript)
        val updated = projector.project(transcript.copy(tools = mapOf("c" to ToolStatus.Running)))
        assertSame(initial.rows.first(), updated.rows.first())
        assertEquals(ToolStatus.Running, updated.rows.last().tools.single().status)
        assertEquals(conversationMessages(transcript.copy(tools = mapOf("c" to ToolStatus.Running))), updated.settled)
        val cleared = projector.project(transcript)
        assertEquals(null, cleared.rows.last().tools.single().status)
    }

    @Test
    fun `persisted custom activity is not duplicated while its live event finishes`() {
        val custom = Json.parseToJsonElement("""{"role":"custom","content":"Notice","display":true}""").jsonObject
        val transcript = Transcript("one", listOf(entry("live", custom.toString())), StreamingMessage("live", custom))
        val result = TranscriptProjector().project(transcript)
        assertEquals(1, result.rows.size)
        assertEquals(null, result.live)
        assertEquals(1, conversationListItems(conversationMessages(transcript)).size)
    }
}
