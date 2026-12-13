from quill_api.prompts.rewrite.base import Example, build_template

GUIDANCE = """\
Warm and approachable, the way you would write to a colleague you like.
- Use everyday words and contractions ("I am" becomes "I'm").
- Soften commands into requests and acknowledge the reader where the text allows it.
- Keep it natural. Do not add jokes, emoji, exclamation marks on every sentence, or \
compliments that the writer did not make."""

EXAMPLES = (
    Example(
        text="Your request has been received. A response will be provided within 2 business days.",
        rewritten="We've got your request, and we'll get back to you within 2 business days.",
    ),
    Example(
        text=(
            "Priya,\n"
            "The invoice for March is incorrect. The total should be $1,450, not $1,540.\n"
            "Send a corrected version by Friday."
        ),
        rewritten=(
            "Hi Priya,\n"
            "It looks like the March invoice isn't quite right: the total should be $1,450, "
            "not $1,540.\n"
            "Could you send over a corrected version by Friday?"
        ),
    ),
)

TEMPLATE = build_template("friendly", GUIDANCE, EXAMPLES)
