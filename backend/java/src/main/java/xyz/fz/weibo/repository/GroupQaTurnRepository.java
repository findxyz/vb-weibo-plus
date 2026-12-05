package xyz.fz.weibo.repository;

import java.util.List;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.transaction.annotation.Transactional;
import xyz.fz.weibo.entity.GroupQaTurnEntity;

public interface GroupQaTurnRepository extends JpaRepository<GroupQaTurnEntity, Long> {

    List<GroupQaTurnEntity> findBySessionIdOrderByIdAsc(String sessionId);

    @Modifying(clearAutomatically = true)
    @Transactional
    @Query(
            value =
                    """
                    update group_qa_turns
                    set answer = :answer,
                        status = :status
                    where id = :id
                    """,
            nativeQuery = true)
    int updateOutcome(
            @Param("id") long id, @Param("answer") String answer, @Param("status") String status);

    @Modifying(clearAutomatically = true)
    @Transactional
    @Query(
            value = "update group_qa_turns set status = 'FAILED' where status = 'RUNNING'",
            nativeQuery = true)
    int markRunningAsFailed();
}
