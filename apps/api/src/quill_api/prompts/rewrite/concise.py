from quill_api.prompts.rewrite.base import Example, build_template

GUIDANCE = """\
The same message in fewer words.
- Cut filler, repetition and throat-clearing ("I just wanted to reach out to let you know").
- Prefer one short word to a phrase ("in order to" becomes "to", "due to the fact that" \
becomes "because").
- Keep every fact, request, name and number. Shorter must not mean less information.
- Keep the same lines: shorten each line, do not merge or drop lines.
- Do not turn sentences into fragments or note form."""

EXAMPLES = (
    Example(
        text=(
            "I just wanted to reach out and let you know that, due to the fact that the "
            "venue is unavailable, we are going to have to move the workshop from Tuesday "
            "to Wednesday at 10am."
        ),
        rewritten=(
            "Because the venue is unavailable, we have to move the workshop from Tuesday to "
            "Wednesday at 10am."
        ),
    ),
    Example(
        text=(
            "Hi Tomás,\n"
            "At this point in time we are still in the process of waiting for the final "
            "numbers to come in from the finance team.\n"
            "I will make sure to send them over to you as soon as I possibly can."
        ),
        rewritten=(
            "Hi Tomás,\n"
            "We are still waiting for the final numbers from the finance team.\n"
            "I will send them to you as soon as I can."
        ),
    ),
)

TEMPLATE = build_template("concise", GUIDANCE, EXAMPLES)
