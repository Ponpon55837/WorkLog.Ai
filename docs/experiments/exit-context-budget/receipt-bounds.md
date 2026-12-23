# 8 個寫入操作：今天回覆的靜態上界

由 `run-receipts.mjs --table` 產生，不要手改。寬度是 JSON 字元數。

| 操作 | 回覆 | 沒有匯入值時的上界 | 實際造出 | 匯入後沒有上界的欄位（放 30,000 字元量到） |
| --- | --- | ---: | ---: | --- |
| `work_request_outstanding_cleanup` | the open request | 1551 | 1464 | projects.id: 30449 |
| `work_request_outstanding_cleanup` | refused: unregistered folder, 5 matching projects | 8869 | 6696 | projects.name: 753 |
| `work_request_agent_review` | the request | 1739 | 1284 | projects.id: 30537<br>projects.name: 30564<br>failure_reason: 30591 |
| `work_request_agent_review` | refused: unregistered folder, 5 matching projects | 8869 | 6696 | projects.name: 755 |
| `work_update_session_title` | the title written | 7794 | 6861 | sessions.title: 33010 |
| `work_update_session_title` | not found | 1842 | 1369 | 無 |
| `work_attach_evidence` | the evidence | 20461 | 20161 | evidence.summary: 30392<br>projects.id: 30344 |
| `work_attach_evidence` | not found | 1842 | 1369 | 無 |
| `work_request_knowledge_candidates` | the request | 1797 | 1586 | projects.id: 30839<br>projects.name: 30866<br>source_session_ids_json: 30839<br>failure_reason: 30893 |
| `work_request_knowledge_candidates` | refused: unregistered folder, 5 matching projects | 8869 | 6696 | projects.name: 755 |
| `work_mark_knowledge_page_checked` | the page checked | 1743 | 1676 | knowledge_pages.checked_through_session_id: 30352 |
| `work_mark_knowledge_page_checked` | refused: unregistered folder, 5 matching projects | 8869 | 6696 | projects.name: 755 |
| `work_request_metadata_backfill` | the request, 500 Sessions with gaps | 22693 | 22517 | projects.id: 32309<br>projects.name: 32336<br>idempotency_key: 30545<br>source_session_ids_json: 41306 |
| `work_request_metadata_backfill` | refused: unregistered folder, 5 matching projects | 8869 | 6696 | projects.name: 755 |
| `work_cancel_metadata_backfill` | the request, 500 Sessions with gaps | 22703 | 22625 | projects.id: 32417<br>projects.name: 32444<br>source_session_ids_json: 41414<br>idempotency_key: 30653 |
| `work_cancel_metadata_backfill` | not found | 1842 | 1369 | 無 |

## `work_request_outstanding_cleanup`：the open request

| 欄位 | 最大寬度 | 來源 | 匯入後沒有上界 |
| --- | ---: | --- | --- |
| outcome | 37 | closed set |  |
| request.id | 38 | UUID | outstanding_cleanup_requests.id |
| request.projectId | 38 | UUID | projects.id |
| request.projectName | 962 | project name, cut, at most 160 units |  |
| request.projectNameTruncated | 5 | boolean |  |
| request.status | 17 | closed set |  |
| request.requestedAt | 26 | canonical instant |  |
| request.completedAt | 26 | canonical instant |  |
| request.itemCount | 7 | count, 7 digits |  |
| request.examinedCount | 7 | count, 7 digits |  |
| request.proposalCount | 7 | count, 7 digits |  |
| duplicate | 5 | boolean |  |
| server | 184 | server value, supervised, update available |  |

## `work_request_outstanding_cleanup`：refused: unregistered folder, 5 matching projects

| 欄位 | 最大寬度 | 來源 | 匯入後沒有上界 |
| --- | ---: | --- | --- |
| outcome | 9 | closed set |  |
| projectRoot | 6002 | projectRoot sent (a relative one also gets the working folder), at most 1000 units |  |
| projectStatus | 14 | closed set |  |
| reason | 260 | text written by the product |  |
| matchingProjects | 2316 | 5 projects: name and rootPath cut at 200 characters of JSON text, status, truncated |  |
| server | 184 | server value, supervised, update available |  |

## `work_request_agent_review`：the request

| 欄位 | 最大寬度 | 來源 | 匯入後沒有上界 |
| --- | ---: | --- | --- |
| outcome | 22 | closed set |  |
| request.id | 38 | UUID | agent_review_requests.id |
| request.projectId | 38 | UUID | projects.id |
| request.projectName | 722 | project name (Web form), at most 120 units | projects.name |
| request.status | 17 | closed set |  |
| request.requestedAt | 26 | canonical instant |  |
| request.startedAt | 26 | canonical instant |  |
| request.failureReason | 70 | text written by the product | failure_reason |
| request.completedAt | 26 | canonical instant |  |
| request.itemCount | 7 | count, 7 digits |  |
| request.omittedCount | 7 | count, 7 digits |  |
| request.decisionCount | 7 | count, 7 digits |  |
| request.candidateCount | 7 | count, 7 digits |  |
| request.knowledgeCount | 7 | count, 7 digits |  |
| request.appliedCount | 7 | count, 7 digits |  |
| request.skippedCount | 7 | count, 7 digits |  |
| request.openCount | 7 | count, 7 digits |  |
| duplicate | 5 | boolean |  |
| remaining | 7 | count, 7 digits |  |
| unchecked.comparisonBudget | 7 | count, 7 digits |  |
| unchecked.reason | 160 | text written by the product |  |
| server | 184 | server value, supervised, update available |  |

## `work_request_agent_review`：refused: unregistered folder, 5 matching projects

| 欄位 | 最大寬度 | 來源 | 匯入後沒有上界 |
| --- | ---: | --- | --- |
| outcome | 9 | closed set |  |
| projectRoot | 6002 | projectRoot sent (a relative one also gets the working folder), at most 1000 units |  |
| projectStatus | 14 | closed set |  |
| reason | 260 | text written by the product |  |
| matchingProjects | 2316 | 5 projects: name and rootPath cut at 200 characters of JSON text, status, truncated |  |
| server | 184 | server value, supervised, update available |  |

## `work_update_session_title`：the title written

| 欄位 | 最大寬度 | 來源 | 匯入後沒有上界 |
| --- | ---: | --- | --- |
| outcome | 15 | closed set |  |
| duplicate | 5 | boolean |  |
| previousTitle | 1802 | stored title, at most 300 units | sessions.title |
| session.id | 1202 | Session id sent, at most 200 units |  |
| session.executionStatus | 11 | closed set |  |
| session.startedAt | 26 | canonical instant |  |
| session.completedAt | 26 | canonical instant |  |
| session.updatedAt | 26 | canonical instant |  |
| session.writeRevision | 60 | database hash and a safe integer |  |
| session.verificationStatus | 13 | closed set |  |
| session.changedFilesCount | 7 | count, 7 digits |  |
| hint | 400 | text written by the product |  |
| title | 1802 | title sent, masked (a marker is at most 6 characters for each unit it hides), at most 300 units |  |
| redactions.total | 7 | count, 7 digits |  |
| redactions.byKind.github_token | 7 | count, 7 digits |  |
| redactions.byKind.openai_token | 7 | count, 7 digits |  |
| redactions.byKind.anthropic_token | 7 | count, 7 digits |  |
| redactions.byKind.slack_token | 7 | count, 7 digits |  |
| redactions.byKind.google_api_key | 7 | count, 7 digits |  |
| redactions.byKind.aws_access_key | 7 | count, 7 digits |  |
| redactions.byKind.aws_secret_key | 7 | count, 7 digits |  |
| redactions.byKind.private_key | 7 | count, 7 digits |  |
| redactions.byKind.jwt | 7 | count, 7 digits |  |
| redactions.byKind.connection_string_password | 7 | count, 7 digits |  |
| redactions.byKind.environment_secret | 7 | count, 7 digits |  |
| redactions.byKind.private_block | 7 | count, 7 digits |  |
| privateTagWarnings.fields | 10 | text written by the product |  |
| privateTagWarnings.unclosed | 7 | count, 7 digits |  |
| privateTagWarnings.stray | 7 | count, 7 digits |  |
| privateTagWarnings.message | 260 | text written by the product |  |
| server | 184 | server value, supervised, update available |  |

## `work_update_session_title`：not found

| 欄位 | 最大寬度 | 來源 | 匯入後沒有上界 |
| --- | ---: | --- | --- |
| outcome | 11 | closed set |  |
| sessionId | 1202 | sessionId sent, at most 200 units |  |
| idRule | 400 | text written by the product |  |
| server | 184 | server value, supervised, update available |  |

## `work_attach_evidence`：the evidence

| 欄位 | 最大寬度 | 來源 | 匯入後沒有上界 |
| --- | ---: | --- | --- |
| outcome | 19 | closed set |  |
| duplicate | 5 | boolean |  |
| evidence.id | 38 | UUID | evidence.id |
| evidence.sessionId | 1202 | Session id sent, at most 200 units |  |
| evidence.projectId | 38 | UUID | projects.id |
| evidence.kind | 482 | kind sent, at most 80 units |  |
| evidence.reference | 6002 | reference sent, at most 1000 units |  |
| evidence.summary | 12002 | summary sent or, on a duplicate, stored, at most 2000 units | evidence.summary |
| evidence.capturedAt | 26 | canonical instant |  |
| redactions.total | 7 | count, 7 digits |  |
| redactions.byKind.github_token | 7 | count, 7 digits |  |
| redactions.byKind.openai_token | 7 | count, 7 digits |  |
| redactions.byKind.anthropic_token | 7 | count, 7 digits |  |
| redactions.byKind.slack_token | 7 | count, 7 digits |  |
| redactions.byKind.google_api_key | 7 | count, 7 digits |  |
| redactions.byKind.aws_access_key | 7 | count, 7 digits |  |
| redactions.byKind.aws_secret_key | 7 | count, 7 digits |  |
| redactions.byKind.private_key | 7 | count, 7 digits |  |
| redactions.byKind.jwt | 7 | count, 7 digits |  |
| redactions.byKind.connection_string_password | 7 | count, 7 digits |  |
| redactions.byKind.environment_secret | 7 | count, 7 digits |  |
| redactions.byKind.private_block | 7 | count, 7 digits |  |
| server | 184 | server value, supervised, update available |  |

## `work_attach_evidence`：not found

| 欄位 | 最大寬度 | 來源 | 匯入後沒有上界 |
| --- | ---: | --- | --- |
| outcome | 11 | closed set |  |
| sessionId | 1202 | sessionId sent, at most 200 units |  |
| idRule | 400 | text written by the product |  |
| server | 184 | server value, supervised, update available |  |

## `work_request_knowledge_candidates`：the request

| 欄位 | 最大寬度 | 來源 | 匯入後沒有上界 |
| --- | ---: | --- | --- |
| outcome | 29 | closed set |  |
| duplicate | 5 | boolean |  |
| request.id | 38 | UUID | knowledge_candidate_requests.id |
| request.projectId | 38 | UUID | projects.id |
| request.projectName | 722 | project name (Web form), at most 120 units | projects.name |
| request.status | 17 | closed set |  |
| request.requestedAt | 26 | canonical instant |  |
| request.startedAt | 26 | canonical instant |  |
| request.failureReason | 70 | text written by the product | failure_reason |
| request.sourceSessionIds | 391 | ids of at most 10 Sessions | source_session_ids_json, sessions.id |
| request.candidateCount | 7 | count, 7 digits | candidate_count (23 digits) |
| remaining.uncoveredSessions | 7 | count, 7 digits |  |
| remaining.highValueSessions | 7 | count, 7 digits |  |
| server | 184 | server value, supervised, update available |  |

## `work_request_knowledge_candidates`：refused: unregistered folder, 5 matching projects

| 欄位 | 最大寬度 | 來源 | 匯入後沒有上界 |
| --- | ---: | --- | --- |
| outcome | 9 | closed set |  |
| projectRoot | 6002 | projectRoot sent (a relative one also gets the working folder), at most 1000 units |  |
| projectStatus | 14 | closed set |  |
| reason | 260 | text written by the product |  |
| matchingProjects | 2316 | 5 projects: name and rootPath cut at 200 characters of JSON text, status, truncated |  |
| server | 184 | server value, supervised, update available |  |

## `work_mark_knowledge_page_checked`：the page checked

| 欄位 | 最大寬度 | 來源 | 匯入後沒有上界 |
| --- | ---: | --- | --- |
| outcome | 24 | closed set |  |
| page.slug | 42 | slug sent, at most 40 characters of [a-z0-9-] |  |
| page.version | 7 | count, 7 digits |  |
| page.status | 14 | closed set |  |
| page.newSessionCount | 7 | count, 7 digits |  |
| page.checkedThrough.sessionId | 1202 | Session id sent, at most 200 units | knowledge_pages.checked_through_session_id |
| page.checkedThrough.completedAt | 26 | canonical instant |  |
| page.sourcedThrough | 26 | canonical instant |  |
| page.needsReview | 5 | boolean |  |
| page.updateRequestedAt | 26 | canonical instant |  |
| server | 184 | server value, supervised, update available |  |

## `work_mark_knowledge_page_checked`：refused: unregistered folder, 5 matching projects

| 欄位 | 最大寬度 | 來源 | 匯入後沒有上界 |
| --- | ---: | --- | --- |
| outcome | 9 | closed set |  |
| projectRoot | 6002 | projectRoot sent (a relative one also gets the working folder), at most 1000 units |  |
| projectStatus | 14 | closed set |  |
| reason | 260 | text written by the product |  |
| matchingProjects | 2316 | 5 projects: name and rootPath cut at 200 characters of JSON text, status, truncated |  |
| server | 184 | server value, supervised, update available |  |

## `work_request_metadata_backfill`：the request, 500 Sessions with gaps

| 欄位 | 最大寬度 | 來源 | 匯入後沒有上界 |
| --- | ---: | --- | --- |
| outcome | 27 | closed set |  |
| duplicate | 5 | boolean |  |
| request.id | 38 | UUID | metadata_backfill_requests.id |
| request.idempotencyKey | 1802 | idempotencyKey sent, at most 300 units | idempotency_key |
| request.scopeType | 9 | closed set |  |
| request.projectId | 38 | UUID | projects.id |
| request.projectName | 722 | project name (Web form), at most 120 units | projects.name |
| request.status | 17 | closed set |  |
| request.requestedAt | 26 | canonical instant |  |
| request.startedAt | 26 | canonical instant |  |
| request.completedAt | 26 | canonical instant |  |
| request.failureReason | 70 | text written by the product | failure_reason |
| request.sourceSessionIds | 19501 | ids of at most 500 Sessions | source_session_ids_json |
| server | 184 | server value, supervised, update available |  |

## `work_request_metadata_backfill`：refused: unregistered folder, 5 matching projects

| 欄位 | 最大寬度 | 來源 | 匯入後沒有上界 |
| --- | ---: | --- | --- |
| outcome | 9 | closed set |  |
| projectRoot | 6002 | projectRoot sent (a relative one also gets the working folder), at most 1000 units |  |
| projectStatus | 14 | closed set |  |
| reason | 260 | text written by the product |  |
| matchingProjects | 2316 | 5 projects: name and rootPath cut at 200 characters of JSON text, status, truncated |  |
| server | 184 | server value, supervised, update available |  |

## `work_cancel_metadata_backfill`：the request, 500 Sessions with gaps

| 欄位 | 最大寬度 | 來源 | 匯入後沒有上界 |
| --- | ---: | --- | --- |
| outcome | 37 | closed set |  |
| duplicate | 5 | boolean |  |
| request.id | 38 | UUID | metadata_backfill_requests.id |
| request.idempotencyKey | 1802 | idempotencyKey sent, at most 300 units | idempotency_key |
| request.scopeType | 9 | closed set |  |
| request.projectId | 38 | UUID | projects.id |
| request.projectName | 722 | project name (Web form), at most 120 units | projects.name |
| request.status | 17 | closed set |  |
| request.requestedAt | 26 | canonical instant |  |
| request.startedAt | 26 | canonical instant |  |
| request.completedAt | 26 | canonical instant |  |
| request.failureReason | 70 | text written by the product | failure_reason |
| request.sourceSessionIds | 19501 | ids of at most 500 Sessions | source_session_ids_json |
| server | 184 | server value, supervised, update available |  |

## `work_cancel_metadata_backfill`：not found

| 欄位 | 最大寬度 | 來源 | 匯入後沒有上界 |
| --- | ---: | --- | --- |
| outcome | 11 | closed set |  |
| requestId | 1202 | requestId sent, at most 200 units |  |
| idRule | 400 | text written by the product |  |
| server | 184 | server value, supervised, update available |  |
