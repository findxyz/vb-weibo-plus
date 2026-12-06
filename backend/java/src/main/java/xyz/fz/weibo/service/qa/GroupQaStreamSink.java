package xyz.fz.weibo.service.qa;

import xyz.fz.weibo.domain.GroupQaStreamEvent;

public interface GroupQaStreamSink {

    void emit(GroupQaStreamEvent event);

    void complete();
}
