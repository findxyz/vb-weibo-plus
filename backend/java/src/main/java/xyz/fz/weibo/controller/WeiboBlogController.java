package xyz.fz.weibo.controller;

import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import xyz.fz.weibo.api.LongTextApi;
import xyz.fz.weibo.api.MyBlogApi;
import xyz.fz.weibo.api.PostCommentApi;
import xyz.fz.weibo.api.PostLikeApi;
import xyz.fz.weibo.api.SearchProfileApi;
import xyz.fz.weibo.domain.PostCommentPage;
import xyz.fz.weibo.domain.PostLikeState;
import xyz.fz.weibo.model.request.LongTextRequest;
import xyz.fz.weibo.model.request.MyBlogRequest;
import xyz.fz.weibo.model.request.SearchProfileRequest;
import xyz.fz.weibo.model.response.LongTextResponse;
import xyz.fz.weibo.model.response.MyBlogResponse;
import xyz.fz.weibo.model.response.SearchProfileResponse;

@RestController
@RequestMapping("/weibo/blog")
public class WeiboBlogController {

    private final MyBlogApi myBlogApi;
    private final LongTextApi longTextApi;
    private final SearchProfileApi searchProfileApi;
    private final PostLikeApi postLikeApi;
    private final PostCommentApi postCommentApi;

    public WeiboBlogController(
            MyBlogApi myBlogApi,
            LongTextApi longTextApi,
            SearchProfileApi searchProfileApi,
            PostLikeApi postLikeApi,
            PostCommentApi postCommentApi) {
        this.myBlogApi = myBlogApi;
        this.longTextApi = longTextApi;
        this.searchProfileApi = searchProfileApi;
        this.postLikeApi = postLikeApi;
        this.postCommentApi = postCommentApi;
    }

    @GetMapping("/like")
    public PostLikeState queryLike(@RequestParam long id) {
        return postLikeApi.query(id);
    }

    @PostMapping("/like")
    public ResponseEntity<Void> setLike(@RequestParam long id, @RequestParam boolean liked) {
        postLikeApi.setLike(id, liked);
        return ResponseEntity.noContent().build();
    }

    @GetMapping("/comments")
    public PostCommentPage queryComments(
            @RequestParam long id,
            @RequestParam long uid,
            @RequestParam(required = false) String maxId,
            @RequestParam(defaultValue = "20") int count) {
        return postCommentApi.queryComments(id, uid, maxId, count);
    }

    @GetMapping("/commentReplies")
    public PostCommentPage queryCommentReplies(
            @RequestParam String rootCommentId,
            @RequestParam long uid,
            @RequestParam(required = false) String maxId,
            @RequestParam(defaultValue = "20") int count) {
        return postCommentApi.queryReplies(rootCommentId, uid, maxId, count);
    }

    @PostMapping("/commentLike")
    public ResponseEntity<Void> setCommentLike(
            @RequestParam String commentId, @RequestParam boolean liked) {
        postCommentApi.setLike(commentId, liked);
        return ResponseEntity.noContent().build();
    }

    @GetMapping("/mymblog")
    public MyBlogResponse myblog(
            @RequestParam Long uid,
            @RequestParam Integer page,
            @RequestParam(required = false) String sinceId) {
        return myBlogApi.myBlog(new MyBlogRequest(uid, page, sinceId));
    }

    @GetMapping("/longtext")
    public LongTextResponse longtext(@RequestParam String id) {
        return longTextApi.longText(new LongTextRequest(id));
    }

    @GetMapping("/searchProfile")
    public SearchProfileResponse searchProfile(
            @RequestParam Long uid,
            @RequestParam Integer page,
            @RequestParam Long startTime,
            @RequestParam Long endTime) {
        return searchProfileApi.searchProfile(
                new SearchProfileRequest(uid, page, startTime, endTime));
    }
}
