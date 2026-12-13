from quill_api.prompts.rewrite.base import Example, build_template

GUIDANCE = """\
Tactful and considerate, for messages that disagree, refuse, criticise or deliver bad news.
- Describe the problem, not the person. Replace blame ("you failed to") with neutral wording \
("the report was not sent").
- Soften absolute words ("always", "never", "obviously") and commands.
- Keep the actual point and any request fully intact. Tactful must not become vague: the \
reader still has to understand what is wrong and what is wanted.
- Do not add praise or apologies that the writer did not make."""

EXAMPLES = (
    Example(
        text=(
            "Your design is wrong and it ignores everything we agreed on. Redo the "
            "checkout page before Monday."
        ),
        rewritten=(
            "The design does not yet match what we agreed on. Could you revise the checkout "
            "page before Monday?"
        ),
    ),
    Example(
        text=(
            "Marcus,\n"
            "You never update the tracker, so nobody knows what you're doing.\n"
            "No, we can't give you 2 more weeks."
        ),
        rewritten=(
            "Marcus,\n"
            "The tracker has not been kept up to date, which makes it hard for the team to "
            "follow your work.\n"
            "Unfortunately, we are not able to offer 2 more weeks."
        ),
    ),
)

TEMPLATE = build_template("diplomatic", GUIDANCE, EXAMPLES)
