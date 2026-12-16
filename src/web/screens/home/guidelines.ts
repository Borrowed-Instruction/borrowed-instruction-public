// Guidelines & Governance, copied from design/prototype/project/ui_kits/borrowed-instruction/guidelines.js.

export type GuideSection = {
  id: string
  num: string
  label: string
  intro: string[]
  blocks: { heading: string; paras: string[] }[]
}

export const GUIDELINES: { lead: string[]; sections: GuideSection[] } = {
  "lead": [
    "Borrowed Instruction (BI) is an open image library shaped by the people who contribute to it. These guidelines outline the principles and responsibilities involved in sharing images, creating labels, and participating in the collective exploration of visual culture.",
    "BI welcomes different perspectives, unexpected connections, and alternative ways of interpreting images. At the same time, contributing to a shared image library requires consideration of the people, contexts, and rights connected to the images we share.",
    "The following guidelines provide a framework for participation, image labelling, content moderation, and the responsible use of images on BI."
  ],
  "sections": [
    {
      "id": "community",
      "num": "01",
      "label": "Community Guidelines",
      "intro": [
        "BI is a shared space for exploring, collecting, and reinterpreting images. We welcome people who are curious about visual culture and interested in how images can be understood differently across people and contexts.",
        "Anyone can browse the image library. Registered users can contribute images and create labels, helping shape the evolving relationships between images.",
        "By participating in BI, users are invited to engage thoughtfully with images and with the interpretations of others."
      ],
      "blocks": [
        {
          "heading": "Respect different perspectives",
          "paras": [
            "BI encourages multiple interpretations rather than a single, fixed reading of an image. Different opinions, associations, and disagreements are part of the process of exploring how images acquire meaning. Differences in interpretation are welcome. Harassment, discriminatory abuse, threats, and personal attacks are not."
          ]
        },
        {
          "heading": "Contribute responsibly",
          "paras": [
            "When uploading images or creating labels, consider how your contributions may affect others and how they may be understood outside their original contexts.",
            "Do not use BI to harass, threaten, intimidate, or deliberately target individuals or groups. Avoid sharing private or sensitive information about others without an appropriate basis."
          ]
        },
        {
          "heading": "Participate in good faith",
          "paras": [
            "Labels and image contributions should contribute to the exploration of visual culture rather than deliberately mislead, impersonate others, or disrupt the participation of other users. BI values curiosity, experimentation, and critical engagement. Users are encouraged to approach images with openness while remaining attentive to the responsibilities involved in sharing and interpreting them.",
            "By contributing to BI, users agree to follow these guidelines and the applicable requirements outlined in the other sections."
          ]
        }
      ]
    },
    {
      "id": "images",
      "num": "02",
      "label": "Image & Labelling Guidelines",
      "intro": [
        "Images and labels form the foundation of Borrowed Instruction. Through contributions from different users, images can be grouped, recontextualised, and connected in ways that extend beyond their original meanings.",
        "BI welcomes images that invite observation, interpretation, and unexpected associations. Labels are not limited to descriptions of what an image contains; they may also express concepts, ideas, questions, or personal perspectives."
      ],
      "blocks": [
        {
          "heading": "Contributing images",
          "paras": [
            "Registered users may contribute images to the library. Before uploading an image, consider its source, the rights associated with its use, and any privacy or consent concerns that may arise.",
            "Where possible, include information about the image’s source or creator. Do not upload images that you do not have the right or an appropriate basis to share.",
            "Images that raise concerns about copyright, privacy, consent, or potential harm may be reported and reviewed in accordance with BI’s content moderation guidelines."
          ]
        },
        {
          "heading": "Creating labels",
          "paras": [
            "Labels may be descriptive, conceptual, associative, or interpretive. They can identify visible elements in an image, connect images through shared themes, or express ideas that emerge from the act of looking.",
            "A label does not need to represent a definitive or universally agreed interpretation. BI encourages users to explore connections that may not be immediately obvious and to consider how different labels can change the way an image is understood.",
            "However, labels should not be used to harass individuals, promote discriminatory abuse, expose private information, or deliberately present harmful speculation as fact."
          ]
        },
        {
          "heading": "Context, ambiguity, and interpretation",
          "paras": [
            "Images can carry different meanings depending on where they appear, who encounters them, and how they are grouped with other images.",
            "BI recognises ambiguity and disagreement as part of this process. A label may create a connection for one user while prompting a different interpretation in another.",
            "When adding factual information about an image, distinguish verifiable information from personal interpretation. Take particular care when making claims about identifiable people, events, or sensitive subjects.",
            "Labels and image groupings may give rise to new associations over time. These changing relationships are part of the ongoing development of the library."
          ]
        }
      ]
    },
    {
      "id": "moderation",
      "num": "03",
      "label": "Content Moderation",
      "intro": [
        "BI is an open image library where contributions are made by registered users and are visible to the public. Content is not reviewed before it appears in the library.",
        "BI’s approach to moderation is intended to address reported concerns while preserving space for interpretation, experimentation, and critical engagement with images."
      ],
      "blocks": [
        {
          "heading": "Reporting content",
          "paras": [
            "Users may report images, labels, or other contributions that they believe raise concerns under these guidelines. Such concerns may relate to harassment, discriminatory abuse, privacy, consent, copyright, misleading factual claims, or other potentially harmful uses of the platform.",
            "When reporting content, users are encouraged to identify the relevant image or label and explain the nature of their concern."
          ]
        },
        {
          "heading": "Reviewing reported content",
          "paras": [
            "Reported content may be reviewed in light of the relevant guidelines and the context in which the image or label appears.",
            "The presence of controversial subject matter, an unfamiliar interpretation, or a disagreement between users does not, by itself, mean that content violates these guidelines.",
            "Where concerns are identified, possible responses may include requesting changes to a label, restricting access to content, or removing a contribution, depending on the circumstances and the options available to the platform."
          ]
        },
        {
          "heading": "Limitations of moderation",
          "paras": [
            "Because content is not reviewed before publication, users may encounter images, labels, or comments that have not been assessed by BI. The presence of content on the platform should not be taken as an endorsement of its accuracy, interpretation, source, or rights status.",
            "The interpretation of images can be subjective, and decisions about reported content may require consideration of context, potential harm, and the rights of people connected to the image."
          ]
        },
        {
          "heading": "Raising concerns",
          "paras": [
            "Concerns about images or labels can be raised through the reporting or contact channels made available by BI. When submitting a concern, providing relevant details can help clarify the issue.",
            "BI aims to maintain a space for open exploration of images while recognising the responsibilities involved in making user-contributed content publicly accessible."
          ]
        }
      ]
    },
    {
      "id": "copyright",
      "num": "04",
      "label": "Copyright & Privacy",
      "intro": [
        "BI brings images from different sources and contexts into a shared space for viewing, labelling, and reinterpretation. This process requires consideration of the rights, privacy, and interests of the people who create, appear in, or are otherwise connected to the images."
      ],
      "blocks": [
        {
          "heading": "Copyright and image ownership",
          "paras": [
            "Uploading an image to BI does not, by itself, transfer copyright ownership to the platform or to other users. Copyright generally remains with the relevant rights holder unless otherwise agreed or established by law.",
            "Registered users are responsible for ensuring that they have the necessary rights, permissions, or other lawful basis to upload and share an image on BI.",
            "Where possible, users should provide information about the image’s source and creator. Attribution supports transparency, but providing a credit or source link does not, on its own, establish permission to use an image.",
            "The presence of an image on BI should not be taken as permission to download, reproduce, distribute, or reuse it elsewhere. Users should consider the applicable rights and permissions before using images outside the platform."
          ]
        },
        {
          "heading": "Privacy and consent",
          "paras": [
            "Images may contain identifiable people or reveal information about their lives, activities, or circumstances. Before uploading an image, users should consider whether its publication may affect someone’s privacy, safety, or other rights.",
            "Avoid uploading private or sensitive material without an appropriate basis to do so. Particular care should be taken with images that reveal sensitive personal information or that may expose someone to unwanted identification, harassment, or harm."
          ]
        },
        {
          "heading": "Requests concerning images",
          "paras": [
            "Rights holders, people depicted in images, and others with legitimate concerns may contact BI to raise questions about a contribution.",
            "When making a request, identify the relevant image or label and explain the concern, including any relevant information about rights, consent, or privacy.",
            "Reported content may be reviewed in accordance with BI’s content moderation approach. Where appropriate and feasible, access to content may be restricted or a contribution may be removed."
          ]
        },
        {
          "heading": "Responsible reuse",
          "paras": [
            "BI supports the exploration and reinterpretation of images, but this does not remove the rights or interests associated with the original material.",
            "Users who wish to reuse an image outside BI should independently establish whether the intended use is permitted, including any applicable copyright, licensing, privacy, or other requirements."
          ]
        }
      ]
    }
  ]
}
