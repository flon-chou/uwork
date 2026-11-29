from uwork_kernel.model_display import display_name_of


def test_display_name_of_segments() -> None:
    assert display_name_of("qwen3.8-flash") == "Qwen3.8-Flash"
    assert display_name_of("deepseek-chat") == "Deepseek-Chat"
    assert display_name_of("gpt-4o-mini") == "Gpt-4o-Mini"
    assert display_name_of("custom_model") == "Custom_Model"


def test_display_name_of_empty() -> None:
    assert display_name_of("") == ""
    assert display_name_of(None) is None
