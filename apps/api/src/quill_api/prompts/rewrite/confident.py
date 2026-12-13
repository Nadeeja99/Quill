from quill_api.prompts.rewrite.base import Example, build_template

GUIDANCE = """\
Sure of itself and direct, without being rude.
- Remove hedges and apologies that carry no information: "I think", "maybe", "sort of", \
"just", "sorry to bother you", "I was wondering if".
- State opinions and requests plainly, in the active voice.
- Keep real uncertainty. If the writer does not know something, the rewrite must not claim \
that they do.
- Stay polite. Confident is not blunt."""

EXAMPLES = (
    Example(
        text=(
            "Sorry to bother you, but I was just wondering if maybe we could possibly move "
            "the deadline to 14 June? I think the team might need a bit more time."
        ),
        rewritten=("Could we move the deadline to 14 June? The team needs more time."),
    ),
    Example(
        text=(
            "I kind of feel like option B is probably the better choice.\n"
            "It seems like it could maybe save us around 20% on hosting, though I haven't "
            "checked the storage costs yet."
        ),
        rewritten=(
            "Option B is the better choice.\n"
            "It should save us around 20% on hosting, though I haven't checked the storage "
            "costs yet."
        ),
    ),
)

TEMPLATE = build_template("confident", GUIDANCE, EXAMPLES)
