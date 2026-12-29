from datetime import datetime, tzinfo

class IntervalTrigger:
    def __init__(
        self,
        weeks: int = ...,
        days: int = ...,
        hours: int = ...,
        minutes: int = ...,
        seconds: int = ...,
        start_date: datetime | None = ...,
        end_date: datetime | None = ...,
        timezone: tzinfo | None = ...,
        jitter: int | None = ...,
    ) -> None: ...
    def get_next_fire_time(
        self, previous_fire_time: datetime | None, now: datetime
    ) -> datetime | None: ...
