package com.uwork.server.modelgateway.relay.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.uwork.server.commerce.billing.service.GuardService;
import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;

class StreamGuardObserverTest {

    @Test
    void offer合流为最优最新值_收尾flush同步落库() {
        GuardService guard = mock(GuardService.class);
        StreamGuardObserver observer = new StreamGuardObserver(guard, "reply-1", "req-1", 60_000);
        observer.offer(new BigDecimal("1"));
        observer.offer(new BigDecimal("3"));
        verify(guard, never()).observe(anyString(), anyString(), any());
        observer.flush();
        verify(guard).observe("reply-1", "req-1", new BigDecimal("3"));
    }

    @Test
    void flush后不重复落库同一观测() {
        GuardService guard = mock(GuardService.class);
        StreamGuardObserver observer = new StreamGuardObserver(guard, "reply-1", "req-1", 60_000);
        observer.offer(new BigDecimal("2"));
        observer.flush();
        observer.flush();
        verify(guard, times(1)).observe("reply-1", "req-1", new BigDecimal("2"));
    }

    @Test
    void 落库失败按尽力而为吞掉_不阻断在途流与收尾() {
        GuardService guard = mock(GuardService.class);
        doThrow(new IllegalStateException("db down")).when(guard).observe(anyString(), anyString(), any());
        StreamGuardObserver observer = new StreamGuardObserver(guard, "reply-1", "req-1", 60_000);
        observer.offer(BigDecimal.ONE);
        assertThatCode(observer::flush).doesNotThrowAnyException();
    }

    @Test
    void 等值应计不重复落库() {
        GuardService guard = mock(GuardService.class);
        StreamGuardObserver observer = new StreamGuardObserver(guard, "reply-1", "req-1", 60_000);
        observer.offer(new BigDecimal("2"));
        observer.flush();
        observer.offer(new BigDecimal("2"));
        observer.flush();
        verify(guard, times(1)).observe("reply-1", "req-1", new BigDecimal("2"));
    }

    @Test
    void 落库失败不更新基线_同值下次仍重试() {
        GuardService guard = mock(GuardService.class);
        when(guard.observe(anyString(), anyString(), any()))
                .thenThrow(new IllegalStateException("db down"))
                .thenReturn(null);
        StreamGuardObserver observer = new StreamGuardObserver(guard, "reply-1", "req-1", 60_000);
        observer.offer(BigDecimal.ONE);
        observer.flush();
        observer.offer(BigDecimal.ONE);
        observer.flush();
        verify(guard, times(2)).observe("reply-1", "req-1", BigDecimal.ONE);
    }

    @Test
    void 在途落库期间新值到达_flush等待后写最新值且顺序单调() throws Exception {
        GuardService guard = mock(GuardService.class);
        CountDownLatch entered = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        List<BigDecimal> written = Collections.synchronizedList(new ArrayList<>());
        doAnswer(invocation -> {
            written.add(invocation.getArgument(2));
            entered.countDown();
            release.await(2, TimeUnit.SECONDS);
            return null;
        }).when(guard).observe(anyString(), anyString(), any());
        StreamGuardObserver observer = new StreamGuardObserver(guard, "reply-1", "req-1", 10);
        observer.offer(new BigDecimal("1"));
        assertThat(entered.await(2, TimeUnit.SECONDS)).isTrue();
        observer.offer(new BigDecimal("2"));
        Thread flusher = new Thread(observer::flush);
        flusher.start();
        Thread.sleep(30); // flush 阻塞等待在途落库（synchronized drain）后再写最新值
        release.countDown();
        flusher.join(3000);
        assertThat(flusher.isAlive()).isFalse();
        assertThat(written).containsExactly(new BigDecimal("1"), new BigDecimal("2"));
    }

    @Test
    void 后台按节奏落库最新应计() throws Exception {
        GuardService guard = mock(GuardService.class);
        CountDownLatch observed = new CountDownLatch(1);
        doAnswer(invocation -> {
            observed.countDown();
            return null;
        }).when(guard).observe(anyString(), anyString(), any());
        StreamGuardObserver observer = new StreamGuardObserver(guard, "reply-1", "req-1", 20);
        observer.offer(new BigDecimal("5"));
        assertThat(observed.await(2, TimeUnit.SECONDS)).isTrue();
        verify(guard).observe("reply-1", "req-1", new BigDecimal("5"));
        observer.flush();
    }
}
