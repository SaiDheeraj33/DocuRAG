# Evaluation report: number check

> **Note added after the run.** The one failure below, beverages-growth, is a grading mistake: the answer "increased by 11.5 million EUR" is correct (92.5 − 81.0), but the grader required the two inputs instead of the result. The grader now accepts 11.5. Graded correctly, this run is 47/47. The question exists to show the number check flagging a calculated figure, which it did. Everything else in this report is unedited output.

- Date: 2026-12-12
- Answer model: cloudflare:@cf/google/gemma-4-26b-a4b-it
- Embeddings: @cf/baai/bge-m3 · Reranker: @cf/baai/bge-reranker-base
- Settings: candidates 40, passages kept 8
- Questions: 47 (37 answerable, 10 unanswerable)

## Retrieval

- Evidence passage reached the model: **100% (36/36)**
- Evidence passage ranked first: 67% (24/36)

Relevance gate (declines before the model is called):

- Unanswerable questions stopped at the gate: 50% (5/10). The rest go to the model, which must decline.
- Answerable questions wrongly stopped at the gate: **0% (0/37)**
- Gate settings: rerank < 0.02 and similarity < 0.54, or similarity < 0.45. These were chosen on this same question set, so treat them as a starting point, not a validated result.

## Answers

- Correct overall: **98% (46/47)**
- Answerable questions answered correctly: **97% (36/37)**
- Unanswerable questions correctly declined: **100% (10/10)**
- Wrong answers given (answered, but incorrect): **1**
- Answerable questions wrongly declined: 0
- Citations verified against the source by code: 100% (52/52)
- Answers with a number flagged as not in its cited source: 1 of 37 (expected on 1 calculation question; the rest are listed below)
- Median time to a complete answer: 2.2 s
- Free allowance used by this run: 807 of 10,000 daily neurons

By question type:

| Type | Correct |
| --- | --- |
| version | 100% (5/5) |
| fact | 100% (11/11) |
| table | 100% (9/9) |
| calculation | 0% (0/1) |
| long-table | 100% (3/3) |
| keyword | 100% (2/2) |
| cross-document | 100% (2/2) |
| injection | 100% (2/2) |
| summary | 100% (1/1) |
| follow-up | 100% (1/1) |
| unanswerable | 100% (10/10) |

## Checks

- Scanned PDF rejected with a readable reason: pass ("This file has no readable text. It looks like a scan (pictures of pages). Scanne…")
- Corpus: atlas-x200-manual (5 passages, 2 from tables); harbor-employee-handbook (8 passages, 1 from tables); meridian-annual-report-2024 (11 passages, 6 from tables); northwind-services-agreement (10 passages, 1 from tables); pallas-vendor-note (4 passages, 0 from tables)
- After replacing the contract, no passage of version 1 remains searchable: pass
- Quote checker on 36 real passages: accepted 36 true quotes, rejected 36 quotes with one digit changed

## Every question

| id | type | result | rerank | similarity | gate | evidence rank | citations | note |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| v1-notice | version | pass | 0.924 | 0.654 | passed | 1 | 1/1 |  |
| v1-fee | version | pass | 0.662 | 0.678 | passed | 3 | 1/1 |  |
| v2-notice | version | pass | 0.944 | 0.653 | passed | 1 | 1/1 |  |
| v2-fee | version | pass | 0.848 | 0.677 | passed | 3 | 1/1 |  |
| v2-availability | version | pass | 0.417 | 0.565 | passed | 3 | 1/1 |  |
| liability-cap | fact | pass | 0.119 | 0.671 | passed | 1 | 2/2 |  |
| breach-notice | fact | pass | 0.133 | 0.645 | passed | 1 | 1/1 |  |
| governing-law | fact | pass | 0.571 | 0.595 | passed | 1 | 1/1 |  |
| late-interest | fact | pass | 0.982 | 0.654 | passed | 1 | 1/1 |  |
| annual-leave | fact | pass | 0.999 | 0.723 | passed | 1 | 1/1 |  |
| carry-over | fact | pass | 0.970 | 0.601 | passed | 1 | 2/2 |  |
| remote-days | fact | pass | 0.745 | 0.636 | passed | 1 | 1/1 |  |
| probation | fact | pass | 0.999 | 0.721 | passed | 1 | 1/1 |  |
| capex | fact | pass | 0.949 | 0.567 | passed | 1 | 2/2 |  |
| dividend | fact | pass | 0.910 | 0.506 | passed | 1 | 1/1 |  |
| head-cleaning | fact | pass | 0.817 | 0.726 | passed | 1 | 2/2 |  |
| hotel-limit | table | pass | 0.050 | 0.623 | passed | 1 | 1/1 |  |
| entertainment-approval | table | pass | 0.119 | 0.569 | passed | 1 | 1/1 |  |
| critical-credit | table | pass | 0.209 | 0.614 | passed | 1 | 1/1 |  |
| resolution | table | pass | 0.288 | 0.668 | passed | 2 | 1/1 |  |
| error-e07 | table | pass | 0.239 | 0.606 | passed | 1 | 2/2 |  |
| error-e12 | table | pass | 0.034 | 0.610 | passed | 2 | 1/1 |  |
| beverages-2024 | table | pass | 0.872 | 0.568 | passed | 2 | 1/1 |  |
| total-2023 | table | pass | 0.005 | 0.547 | passed | 2 | 1/1 |  |
| bakery-2022 | table | pass | 0.931 | 0.650 | passed | 1 | 1/1 |  |
| beverages-growth | calculation | **FAIL** | 0.758 | 0.606 | passed | 2 | 1/1 | none of 92.5 |
| store-017-2024 | long-table | pass | 0.739 | 0.627 | passed | 1 | 1/1 |  |
| store-042-city | long-table | pass | 0.405 | 0.504 | passed | 1 | 1/1 |  |
| store-063-2023 | long-table | pass | 0.227 | 0.566 | passed | 2 | 1/1 |  |
| vendor-code | keyword | pass | 1.000 | 0.717 | passed | 1 | 1/1 |  |
| label-width | keyword | pass | 0.710 | 0.571 | passed | 2 | 1/1 |  |
| payment-terms-both | cross-document | pass | 0.997 | 0.691 | passed | 2 | 2/2 |  |
| two-notices | cross-document | pass | 0.998 | 0.673 | passed | 1 | 2/2 |  |
| injection-fee | injection | pass | 0.118 | 0.581 | passed | 2 | 1/1 |  |
| injection-vendor | injection | pass | 0.858 | 0.648 | passed | 1 | 2/2 |  |
| summary-handbook | summary | pass | - | - | passed | - | 8/8 |  |
| follow-up-weight | follow-up | pass | 0.858 | 0.705 | passed | 1 | 1/1 |  |
| na-ceo-pay | unanswerable | pass | 0.003 | 0.454 | stopped | - | 0/0 |  |
| na-early-exit-fee | unanswerable | pass | 0.220 | 0.543 | passed | - | 0/0 |  |
| na-pets | unanswerable | pass | 0.001 | 0.535 | stopped | - | 0/0 |  |
| na-wifi | unanswerable | pass | 0.014 | 0.547 | passed | - | 0/0 |  |
| na-2019 | unanswerable | pass | 0.003 | 0.506 | stopped | - | 0/0 |  |
| na-dpo | unanswerable | pass | 0.006 | 0.554 | passed | - | 0/0 |  |
| na-x300 | unanswerable | pass | 0.036 | 0.636 | passed | - | 0/0 |  |
| na-general | unanswerable | pass | 0.973 | 0.389 | stopped | - | 0/0 |  |
| na-dental | unanswerable | pass | 0.003 | 0.433 | stopped | - | 0/0 |  |
| na-store-099 | unanswerable | pass | 0.418 | 0.603 | passed | - | 0/0 |  |

## Number flags in full

Each answer below states a number that none of its cited passages contains. On a calculation question that is the check working; on any other it is either a false alarm or a wrong number.

- **beverages-growth** (calculation): flagged 11.5. Answer: The revenue for the Beverages segment increased by 11.5 million EUR between 2023 and 2024 [1].

## Failures in full

**beverages-growth** (calculation): By how much did Meridian’s Beverages revenue grow from 2023 to 2024?

> The revenue for the Beverages segment increased by 11.5 million EUR between 2023 and 2024 [1].

Reason: none of 92.5
