<?php

use Memex\AI;

class AIAbilitySchemaTest extends WP_UnitTestCase {
	public function test_set_homepage_selects_replaces_and_clears_without_changing_notes(): void {
		wp_set_current_user( self::factory()->user->create( [ 'role' => 'administrator' ] ) );
		$first = self::factory()->post->create( [ 'post_type' => \Memex\CPT::POST_TYPE, 'post_title' => 'Start here', 'post_content' => 'Keep this content', 'post_status' => 'publish' ] );
		$second = self::factory()->post->create( [ 'post_type' => \Memex\CPT::POST_TYPE, 'post_title' => 'Projects', 'post_status' => 'publish' ] );
		$ability = wp_get_ability( 'memex/set-homepage' );
		$this->assertInstanceOf( WP_Ability::class, $ability );
		$this->assertSame( [ 'homepage_id' => $first, 'home_url' => home_url( '/memex/' ) ], $ability->execute( [ 'id' => $first ] ) );
		$this->assertSame( '1', get_post_meta( $first, \Memex\CPT::META_HOMEPAGE, true ) );
		$this->assertSame( $second, $ability->execute( [ 'id' => $second ] )['homepage_id'] );
		$this->assertSame( '', get_post_meta( $first, \Memex\CPT::META_HOMEPAGE, true ) );
		$this->assertSame( '1', get_post_meta( $second, \Memex\CPT::META_HOMEPAGE, true ) );
		$this->assertSame( 0, $ability->execute( [ 'id' => 0 ] )['homepage_id'] );
		$this->assertSame( '', get_post_meta( $second, \Memex\CPT::META_HOMEPAGE, true ) );
		$this->assertSame( 0, $ability->execute( [ 'id' => 0 ] )['homepage_id'] );
		$this->assertSame( 'Start here', get_post( $first )->post_title );
		$this->assertSame( 'Keep this content', get_post( $first )->post_content );
		$this->assertSame( 'publish', get_post_status( $second ) );
	}

	public function test_set_homepage_rejects_an_uneditable_current_homepage_before_switching(): void {
		$owner = self::factory()->user->create( [ 'role' => 'author' ] );
		$other = self::factory()->user->create( [ 'role' => 'author' ] );
		$current = self::factory()->post->create( [ 'post_type' => \Memex\CPT::POST_TYPE, 'post_author' => $other, 'post_status' => 'publish' ] );
		$target = self::factory()->post->create( [ 'post_type' => \Memex\CPT::POST_TYPE, 'post_author' => $owner, 'post_status' => 'publish' ] );
		update_post_meta( $current, \Memex\CPT::META_HOMEPAGE, 1 );
		wp_set_current_user( $owner );
		$ability = wp_get_ability( 'memex/set-homepage' );
		$this->assertInstanceOf( WP_Ability::class, $ability );
		$result = $ability->execute( [ 'id' => $target ] );
		$this->assertWPError( $result );
		$this->assertSame( 'memex_forbidden', $result->get_error_code() );
		$this->assertSame( '1', get_post_meta( $current, \Memex\CPT::META_HOMEPAGE, true ) );
		$this->assertSame( '', get_post_meta( $target, \Memex\CPT::META_HOMEPAGE, true ) );
	}

	public function test_save_note_schema_describes_content_as_markdown_like_editor_text(): void {
		$ability = wp_get_ability( 'memex/save-note' );
		$this->assertInstanceOf( WP_Ability::class, $ability );
		$schema = $ability->get_input_schema();

		$this->assertArrayHasKey( 'content', $schema['properties'] );
		$this->assertSame(
			'Editable Markdown-like body. Replaces existing content.',
			$schema['properties']['content']['description']
		);
		$this->assertArrayNotHasKey( 'content_format', $schema['properties'] );
	}

	public function test_ability_domain_tells_agents_to_use_markdown_for_full_note_saves(): void {
		$domains = AI::register_ability_domains( array() );

		$this->assertStringContainsString( 'editable Markdown-like text', $domains[ AI::CATEGORY ] );
		$this->assertStringContainsString( 'capture appends plain quick text', $domains[ AI::CATEGORY ] );
	}
}
