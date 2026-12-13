from quill_api.prompts.rewrite.base import Example, build_template

GUIDANCE = """\
Professional and respectful, the way you would write to a client or a senior colleague.
- Use complete sentences and standard grammar. Expand contractions ("can't" becomes "cannot").
- Replace slang, filler and casual words with plain standard ones.
- Stay polite and measured. Remove exclamation marks and emoji.
- Do not become stiff or wordy: formal is precise, not long."""

EXAMPLES = (
    Example(
        text="hey Dana, can't make the 3pm call, something came up. can we do thursday instead?",
        rewritten=(
            "Hello Dana, I am unable to attend the 3pm call because something has come up. "
            "Could we hold it on Thursday instead?"
        ),
    ),
    Example(
        text=(
            "quick update on the Atlas launch:\n"
            "- the build's done\n"
            "- QA found 4 bugs, we're gonna fix them by 12 March\n"
            "ping me if anything's unclear!"
        ),
        rewritten=(
            "A brief update on the Atlas launch:\n"
            "- The build is complete.\n"
            "- QA found 4 bugs, which we will fix by 12 March.\n"
            "Please contact me if anything is unclear."
        ),
    ),
)

TEMPLATE = build_template("formal", GUIDANCE, EXAMPLES)
