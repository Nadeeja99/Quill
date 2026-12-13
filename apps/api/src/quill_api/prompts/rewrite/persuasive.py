from quill_api.prompts.rewrite.base import Example, build_template

GUIDANCE = """\
Written to win the reader over to what the writer wants.
- Lead with what matters to the reader, and make the request or recommendation clear.
- Use active, concrete, energetic wording. Remove hedges that weaken the case.
- Persuade with the facts and reasons that are already in the text. Hard rule 1 matters \
most here: do not invent benefits, statistics, urgency, guarantees or social proof.
- No hype, no pressure tactics and no exclamation-mark selling."""

EXAMPLES = (
    Example(
        text=(
            "I think it might be good if we tried the new onboarding flow. In the test it "
            "cut setup time from 12 minutes to 5."
        ),
        rewritten=(
            "Let's switch to the new onboarding flow: in the test it cut setup time from "
            "12 minutes to 5."
        ),
    ),
    Example(
        text=(
            "We are asking for budget for a second support agent.\n"
            "Response times went up to 9 hours last quarter and 3 customers left because "
            "of it.\n"
            "The cost would be about $4,000 a month."
        ),
        rewritten=(
            "We need a second support agent, and we are asking for the budget to hire one.\n"
            "Response times rose to 9 hours last quarter, and 3 customers left because of it.\n"
            "A second agent would cost about $4,000 a month."
        ),
    ),
)

TEMPLATE = build_template("persuasive", GUIDANCE, EXAMPLES)
