from uwork_kernel.model_display import display_name_of


def test_display_name_of_segments() -> None:
    assert display_name_of("qwen3.8-flash") == "Qwen3.8-Flash"
    assert display_name_of("deepseek-chat") == "Deepseek-Chat"
    assert display_name_of("gpt-4o-mini") == "Gpt-4o-Mini"
    assert display_name_of("custom_model") == "Custom_Model"


def test_display_name_of_empty() -> None:
    assert display_name_of("") == ""
    assert display_name_of(None) is None


def test_display_name_only_converts_ascii_letters_and_ascii_space_separates() -> None:
    assert display_name_of("ß-model") == "ß-Model"
    assert display_name_of("straße-model") == "Straße-Model"
    assert display_name_of("MODEL\u00a0NAME") == "Model\u00a0name"
    assert display_name_of("\u00a0gPT\u00a0") == "\u00a0gpt\u00a0"
    assert display_name_of("gPT\tTURBO") == "Gpt\tturbo"
    assert display_name_of("\tgPT\t") == "Gpt"
