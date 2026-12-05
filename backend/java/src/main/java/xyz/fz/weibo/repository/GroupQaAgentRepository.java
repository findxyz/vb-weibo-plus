package xyz.fz.weibo.repository;

import java.util.List;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.transaction.annotation.Transactional;
import xyz.fz.weibo.entity.GroupQaAgentEntity;

public interface GroupQaAgentRepository extends JpaRepository<GroupQaAgentEntity, String> {

    List<GroupQaAgentEntity> findAllByOrderByUpdatedAtDesc();

    @Modifying(clearAutomatically = true)
    @Transactional
    @Query(
            value =
                    """
                    insert into group_qa_agents
                        (id, name, provider, command_path, proxy, model, effort, created_at, updated_at)
                    values
                        (:id, :name, :provider, :commandPath, :proxy, :model, :effort, :createdAt, :updatedAt)
                    """,
            nativeQuery = true)
    int insertAgent(
            @Param("id") String id,
            @Param("name") String name,
            @Param("provider") String provider,
            @Param("commandPath") String commandPath,
            @Param("proxy") String proxy,
            @Param("model") String model,
            @Param("effort") String effort,
            @Param("createdAt") long createdAt,
            @Param("updatedAt") long updatedAt);

    @Modifying(clearAutomatically = true)
    @Transactional
    @Query(
            value =
                    """
                    update group_qa_agents
                    set name = :name,
                        provider = :provider,
                        command_path = :commandPath,
                        proxy = :proxy,
                        model = :model,
                        effort = :effort,
                        updated_at = :updatedAt
                    where id = :id
                    """,
            nativeQuery = true)
    int updateAgent(
            @Param("id") String id,
            @Param("name") String name,
            @Param("provider") String provider,
            @Param("commandPath") String commandPath,
            @Param("proxy") String proxy,
            @Param("model") String model,
            @Param("effort") String effort,
            @Param("updatedAt") long updatedAt);

    @Modifying(clearAutomatically = true)
    @Transactional
    @Query(value = "delete from group_qa_agents where id = :id", nativeQuery = true)
    int deleteAgentById(@Param("id") String id);
}
