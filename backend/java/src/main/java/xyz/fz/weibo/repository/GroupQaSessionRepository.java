package xyz.fz.weibo.repository;

import java.util.Optional;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.transaction.annotation.Transactional;
import xyz.fz.weibo.entity.GroupQaSessionEntity;

public interface GroupQaSessionRepository extends JpaRepository<GroupQaSessionEntity, String> {

    Page<GroupQaSessionEntity> findByGidAndUpdatedAtGreaterThanEqual(
            long gid, long since, Pageable pageable);

    Page<GroupQaSessionEntity> findByGidAndUpdatedAtLessThan(
            long gid, long before, Pageable pageable);

    Optional<GroupQaSessionEntity> findByIdAndGid(String id, long gid);

    @Modifying(clearAutomatically = true)
    @Transactional
    @Query(
            value =
                    """
                    insert into group_qa_sessions
                        (id, gid, title, agent_id, provider, model, effort, external_session_id, created_at, updated_at)
                    values
                        (:id, :gid, :title, :agentId, :provider, :model, :effort, :externalSessionId, :createdAt, :updatedAt)
                    """,
            nativeQuery = true)
    int insertSession(
            @Param("id") String id,
            @Param("gid") long gid,
            @Param("title") String title,
            @Param("agentId") String agentId,
            @Param("provider") String provider,
            @Param("model") String model,
            @Param("effort") String effort,
            @Param("externalSessionId") String externalSessionId,
            @Param("createdAt") long createdAt,
            @Param("updatedAt") long updatedAt);

    @Modifying(clearAutomatically = true)
    @Transactional
    @Query(
            value =
                    """
                    update group_qa_sessions
                    set external_session_id = :externalSessionId,
                        updated_at = :updatedAt
                    where id = :id
                    """,
            nativeQuery = true)
    int updateExternalSessionAndTouch(
            @Param("id") String id,
            @Param("externalSessionId") String externalSessionId,
            @Param("updatedAt") long updatedAt);

    @Modifying(clearAutomatically = true)
    @Transactional
    @Query(
            value = "update group_qa_sessions set updated_at = :updatedAt where id = :id",
            nativeQuery = true)
    int touchUpdatedAt(@Param("id") String id, @Param("updatedAt") long updatedAt);

    static Pageable pageRequest(int page, int size) {
        return PageRequest.of(
                page - 1, size, Sort.by(Sort.Order.desc("updatedAt"), Sort.Order.desc("id")));
    }
}
