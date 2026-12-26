# Who gets the returned book?

[Watch the silent walkthrough](media/walkthrough.mp4) · [Timed captions](media/walkthrough.vtt) · [Transcript](#transcript)

Two readers want the same library book. Alex placed a hold first. Jo placed one a second later.
The PR promises that the reader who waited longest gets the next returned copy.

These examples use the real extension with a sample PR, prepared agent responses and a simulated
provider. No comment was posted. The sequence is edited for clarity. You can
[try a local review](../README.md#quick-start) with any tracked edit.

## Start with a question

Out of 27 changed files, which ones decide who gets the book? Type `hold` in **Find files…**,
select the hold service and inspect the diff. Choose **Start review** to continue in the editor.

![Filtering for hold in a 27-file PR narrows the tree to five results](images/browser.png)

Run **DecomPR: Guided Review** and choose your CLI. Give the agent a review method and a question
to follow. Here the reviewer types “Use REVIEW.md. Follow what happens when a book is returned.”

**Whole Guide** describes the change and groups the files. **This File** follows the editor.
The first group connects the loan service, the hold queue and the pickup email.

![The guide summarizes the change and marks the first group for close review](images/whole-guide.png)

Choose **Open these 3 files as one diff** to read the group together.

![The return section opens as one multi-file diff, with its findings beside it](images/section-diff.png)

## Follow the return

The tour starts with the return request. The loan service closes the loan and calls
`promoteNext`. That function chooses a hold, then the email handler notifies the selected reader.

![Step three of the tour shows ORDER BY created_at DESC in promoteNext](images/tour.png)

The queue calculates positions with `ORDER BY created_at, id`. The return query instead uses
`ORDER BY created_at DESC LIMIT 1`. That one word, `DESC`, puts Jo first. A two-reader check
confirms the result. Alex is still waiting when Jo gets the pickup email.

## Ask on the line

Select the query and ask “If two people are waiting, who gets the book first?”
Use **Threads** to find the reply later. Search matches text inside replies, even when the
original question never mentioned Alex.

![Threads highlights Alex in the matching reply and shows its file and line](images/search.png)

Open the result to return to the query. **Show inline** brings the thread into the editor.

![The expanded reply explains why the newest hold wins and how to reverse the order](images/conversation.png)

## Decide what to post

Write a comment in your own words and choose **Save local draft**.

> Please add a test with two readers. The earlier hold should get the returned copy.

Choose **Post to PR…** to check the provider, repository, PR number, destination and text.
Here the reviewer cancels. The draft stays local.

![Confirmation shows example/library PR 42, line 118, the proposed test and the Cancel and Post buttons](images/confirm.png)

## Come back later

Check **Viewed**, then choose **End Review… → Pause the review**.
Open **Saved & paused** and choose **Resume**.

![The paused review has a Resume button and shows two drafts](images/saved.png)

The question, unsent test request and check mark are still there.

![The reopened file shows the local draft, prior conversation and checked Viewed box](images/resumed.png)

## Review two files out of 127

In a separate local comparison, a generated SDK and a rename account for most of the files.
A small change also limits how many books one reader can borrow per minute.

![Guided Review offers Map first and Full guide for 127 files and 2,486 changed lines](images/map-choice.png)

Choose **Map first**. The map uses paths and change sizes. The agent has yet to read any file
in full or report findings.

![The initial map counts 2 focus files, 19 glance files and 106 skip files](images/map.png)

Choose **Review Sections in Depth…** and select **Checkout rate limit**.
Only the two files in that section go on the reading list.

![The checkout limit is checked and the rename and generated client are unchecked](images/depth.png)

Now there is a question to investigate. Does a checkout exactly 60 seconds old still count?
The summary records which sections remain unread.

![After the deeper review a finding asks about the boundary of the one-minute window](images/checkout.png)

## Recover a connection

If Herdr becomes unavailable, your draft stays in the checkout. In this simulated interruption,
**Recover Agent…** appears above the thread. Try the existing connection before starting a new
conversation. See [agent recovery](guide.md#recover-an-agent) for the available options.

![The disconnected status offers Recover Agent above the saved conversation](images/recover.png)

## Transcript

The [timed captions](media/walkthrough.vtt) contain the on-screen text. This transcript also
describes the actions. The example has no audio.

| Time | What happens |
| --- | --- |
| 0:00 | Alex waited longer than Jo. Who gets the returned book? The reviewer filters the PR to five files, previews the hold service and starts the review. |
| 0:08 | Manual review is available. The reviewer opens Guided Review, chooses a CLI and asks it to use REVIEW.md to follow a returned book. |
| 0:16 | The illustrative guide groups related files. The reviewer follows a return from the request handler through the loan service to the queue. |
| 0:24 | The highlighted query picks the newest hold. Jo gets the pickup email while Alex is still waiting. |
| 0:32 | The reviewer asks who gets the book. The illustrative reply explains the ordering. Searching Threads for Alex brings the reviewer back to the answer and the code. |
| 0:43 | The reviewer saves a local request for a two-reader test, previews the comment and cancels. |
| 0:52 | After pausing and resuming, the reviewer sees the draft and the Viewed mark. |

[Try it locally](../README.md#quick-start) · [Full guide](guide.md)
