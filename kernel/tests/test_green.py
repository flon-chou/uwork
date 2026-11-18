import agentscope


def test_agentscope_pinned_version():
    assert agentscope.__version__ == "2.0.12"
