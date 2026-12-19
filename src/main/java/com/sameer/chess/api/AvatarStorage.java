package com.sameer.chess.api;

import com.sameer.chess.api.error.InvalidRequestException;
import jakarta.annotation.PreDestroy;
import java.awt.RenderingHints;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.net.URI;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Set;
import java.util.UUID;
import javax.imageio.ImageIO;
import javax.imageio.stream.MemoryCacheImageInputStream;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.web.multipart.MultipartFile;
import software.amazon.awssdk.core.exception.SdkException;
import software.amazon.awssdk.core.sync.RequestBody;
import software.amazon.awssdk.regions.Region;
import software.amazon.awssdk.services.s3.S3Client;

@Service
final class AvatarStorage {
    private final S3Client s3;
    private final String bucket;
    private final Path root;

    AvatarStorage(@Value("${app.rooms.directory}") String rooms, @Value("${chess.s3.bucket:}") String bucket,
                  @Value("${chess.s3.region:us-east-1}") String region, @Value("${chess.s3.endpoint:}") String endpoint) {
        root = Path.of(rooms).resolve("avatars");
        this.bucket = bucket;
        if (bucket.isBlank()) s3 = null;
        else {
            var builder = S3Client.builder().region(Region.of(region));
            if (!endpoint.isBlank()) builder.endpointOverride(URI.create(endpoint)).forcePathStyle(true);
            s3 = builder.build();
        }
    }

    @PreDestroy void close() { if (s3 != null) s3.close(); }

    private InvalidRequestException invalid() {
        return new InvalidRequestException("Choose a JPEG or PNG up to 2 MB and 4096 pixels per side.");
    }

    // Decode a bounded raster, crop the center and strip metadata before storing it.
    private byte[] raster(MultipartFile file) {
        if (file.isEmpty() || file.getSize() > 2 * 1024 * 1024) throw invalid();
        try (var stream = file.getInputStream(); var in = new MemoryCacheImageInputStream(stream)) {
            var readers = ImageIO.getImageReaders(in);
            if (!readers.hasNext()) throw invalid();
            var reader = readers.next();
            try {
                if (!Set.of("JPEG", "png", "PNG").contains(reader.getFormatName())) throw invalid();
                reader.setInput(in, true, true);
                int w = reader.getWidth(0), h = reader.getHeight(0);
                if (w < 1 || h < 1 || w > 4096 || h > 4096) throw invalid();
                int side = Math.min(w, h);
                int x = (w - side) / 2, y = (h - side) / 2;
                var output = new BufferedImage(256, 256, BufferedImage.TYPE_INT_ARGB);
                var g = output.createGraphics();
                try {
                    g.setRenderingHint(RenderingHints.KEY_INTERPOLATION, RenderingHints.VALUE_INTERPOLATION_BICUBIC);
                    g.drawImage(reader.read(0), 0, 0, 256, 256, x, y, x + side, y + side, null);
                } finally {
                    g.dispose();
                }
                var bytes = new ByteArrayOutputStream();
                ImageIO.write(output, "png", bytes);
                return bytes.toByteArray();
            } finally {
                reader.dispose();
            }
        } catch (IOException | IllegalArgumentException e) {
            throw invalid();
        }
    }

    String save(MultipartFile file) {
        byte[] data = raster(file);
        String key = UUID.randomUUID() + ".png";
        try {
            if (s3 == null) {
                Files.createDirectories(root);
                Files.write(root.resolve(key), data);
            } else {
                s3.putObject(b -> b.bucket(bucket).key("avatars/" + key).contentType("image/png"), RequestBody.fromBytes(data));
            }
            return key;
        } catch (IOException | SdkException e) {
            throw AccountProblem.unavailable();
        }
    }

    byte[] read(String key) {
        if (key == null) throw AccountProblem.missing();
        try {
            return s3 == null ? Files.readAllBytes(root.resolve(key))
                    : s3.getObjectAsBytes(b -> b.bucket(bucket).key("avatars/" + key)).asByteArray();
        } catch (IOException | SdkException e) {
            throw AccountProblem.unavailable();
        }
    }

    void discard(String key) {
        if (key == null) return;
        try {
            if (s3 == null) Files.deleteIfExists(root.resolve(key));
            else s3.deleteObject(b -> b.bucket(bucket).key("avatars/" + key));
        } catch (IOException | SdkException e) {
            org.slf4j.LoggerFactory.getLogger(AvatarStorage.class).warn("Could not remove detached avatar {}", key);
        }
    }
}
